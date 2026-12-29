import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { fetchClientMetadata } from "../src/auth/client-metadata.ts";
import worker from "../src/index.ts";
import {
	addToNewCompany,
	Browser,
	CLAUDE_CALLBACK,
	CLAUDE_ID,
	connectToCompany,
	exchangeCode,
	getToken,
	mockClaudeMetadata,
	newEmail,
	oauthQuery,
	ORIGIN,
	PASSWORD,
	readClaims,
	requestToken,
	signUp,
	startConnecting,
} from "./oauth-client.ts";

beforeEach(mockClaudeMetadata);
afterEach(() => {
	vi.restoreAllMocks();
});

it("tells an AI app where and how to sign in", async () => {
	const browser = new Browser();
	const resource = await browser.send("/.well-known/oauth-protected-resource/mcp");
	expect(await resource.json()).toMatchObject({
		resource: `${ORIGIN}/mcp`,
		authorization_servers: [`${ORIGIN}/api/auth`],
		scopes_supported: ["notes"],
	});

	const server = await browser.send("/.well-known/oauth-authorization-server/api/auth");
	expect(await server.json()).toMatchObject({
		issuer: `${ORIGIN}/api/auth`,
		// Claude and ChatGPT need these two before they use a metadata document.
		client_id_metadata_document_supported: true,
		token_endpoint_auth_methods_supported: expect.arrayContaining(["none"]),
		code_challenge_methods_supported: ["S256"],
		authorization_response_iss_parameter_supported: true,
		grant_types_supported: ["authorization_code", "refresh_token"],
	});
});

it("signs a new user in from Claude and gives a token for their own company", async () => {
	const browser = new Browser();
	const signIn = await startConnecting(browser);
	expect(signIn.pathname).toBe("/sign-in");

	const consent = await signUp(browser, signIn);
	expect(consent.pathname).toBe("/consent");
	const page = await (await browser.send(consent.pathname + consent.search)).text();
	expect(page).toContain("<strong>Claude</strong>");
	expect(page).toContain("confirmed by <strong>claude.ai</strong>");
	expect(page).toContain("Personal company");

	const callback = await browser.nextStep("/oauth2/consent", {
		accept: true,
		oauth_query: oauthQuery(consent),
	});
	expect(callback.origin + callback.pathname).toBe(CLAUDE_CALLBACK);
	expect(callback.searchParams.get("state")).toBe("abc");

	const token = await exchangeCode(callback);
	expect(token.expires_in).toBe(600);
	const claims = readClaims(token.access_token);
	expect(claims).toMatchObject({
		iss: `${ORIGIN}/api/auth`,
		org_id: `personal-${claims.sub}`,
		scope: "notes offline_access",
	});
	expect([claims.aud].flat()).toEqual([`${ORIGIN}/mcp`]);

	// Ten minutes later the app renews its token, and the company stays the same.
	const renewed = await getToken({
		grant_type: "refresh_token",
		refresh_token: token.refresh_token,
	});
	expect(readClaims(renewed.access_token).org_id).toBe(claims.org_id);
});

it("gives no token when the user does not allow it", async () => {
	const browser = new Browser();
	const consent = await signUp(browser, await startConnecting(browser));
	const callback = await browser.nextStep("/oauth2/consent", {
		accept: false,
		oauth_query: oauthQuery(consent),
	});
	expect(callback.searchParams.get("error")).toBe("access_denied");
	expect(callback.searchParams.has("code")).toBe(false);
});

it("gives no token to someone who stole the code but not the app's secret value", async () => {
	const browser = new Browser();
	const consent = await signUp(browser, await startConnecting(browser));
	const callback = await browser.nextStep("/oauth2/consent", {
		accept: true,
		oauth_query: oauthQuery(consent),
	});
	const response = await requestToken({
		grant_type: "authorization_code",
		code: callback.searchParams.get("code") ?? "",
		code_verifier: "a-guess-that-is-long-enough-to-be-a-valid-verifier-value",
		redirect_uri: CLAUDE_CALLBACK,
	});
	expect(response.status).toBeGreaterThanOrEqual(400);
});

it("creates one personal company, with its user as admin, however often they sign in", async () => {
	const email = newEmail();
	await signUp(new Browser(), await startConnecting(new Browser()), email);
	const again = await new Browser().post("/sign-in/email", { email, password: PASSWORD });
	expect(again.status).toBe(200);

	const { results } = await env.AUTH_DB.prepare(
		"SELECT member.role, organization.id FROM member JOIN user ON user.id = member.userId JOIN organization ON organization.id = member.organizationId WHERE user.email = ?",
	)
		.bind(email)
		.all();
	expect(results).toEqual([{ role: "admin", id: expect.stringMatching(/^personal-/) }]);
});

it("refuses a wrong password", async () => {
	const email = newEmail();
	await signUp(new Browser(), await startConnecting(new Browser()), email);
	const response = await new Browser().post("/sign-in/email", {
		email,
		password: "wrong password",
	});
	expect(response.status).toBe(401);
});

it("lets someone in two companies choose, and ties the token to that choice", async () => {
	const email = newEmail();
	const browser = new Browser();
	await signUp(browser, await startConnecting(browser), email);
	const shop = await addToNewCompany(email, "Karachi Foods");

	const choose = await startConnecting(browser);
	expect(choose.pathname).toBe("/select-company");
	const page = await (await browser.send(choose.pathname + choose.search)).text();
	expect(page).toContain("Personal company");
	expect(page).toContain("Karachi Foods");

	expect(readClaims(await connectToCompany(browser, shop)).org_id).toBe(shop);
});

it("does not let anyone switch to a company they are not in", async () => {
	const owner = new Browser();
	const email = newEmail();
	await signUp(owner, await startConnecting(owner), email);
	const company = await env.AUTH_DB.prepare(
		"SELECT member.organizationId FROM member JOIN user ON user.id = member.userId WHERE user.email = ?",
	)
		.bind(email)
		.first<string>("organizationId");

	const stranger = new Browser();
	await signUp(stranger, await startConnecting(stranger));
	const response = await stranger.post("/organization/set-active", { organizationId: company });
	expect(response.status).toBe(403);
});

it("shows an unknown app's name as plain text, with a warning", async () => {
	const browser = new Browser();
	const callback = "https://app.example/callback";
	const registered = await browser.post("/oauth2/register", {
		client_name: "<script>alert(1)</script>",
		redirect_uris: [callback],
		token_endpoint_auth_method: "none",
	});
	const { client_id } = z.object({ client_id: z.string() }).parse(await registered.json());
	const consent = await signUp(
		browser,
		await startConnecting(browser, { clientId: client_id, callback }),
	);
	const page = await (await browser.send(consent.pathname + consent.search)).text();
	expect(page).toContain("&#60;script&#62;alert(1)&#60;/script&#62;");
	expect(page).not.toContain("<script>alert(1)");
	expect(page).toContain("We could not confirm who made this app");
	expect(page).toContain("app.example");
});

it("refuses a consent page whose address was changed", async () => {
	const browser = new Browser();
	const consent = await signUp(browser, await startConnecting(browser));
	consent.searchParams.set("redirect_uri", "https://attacker.example/");
	expect((await browser.send(consent.pathname + consent.search)).status).toBe(400);
});

it("only fetches app details from hosts it knows", async () => {
	for (const url of [
		"https://attacker.example/client.json",
		"http://claude.ai/client.json",
		"https://claude.ai.attacker.example/client.json",
		"https://claude.ai:8443/client.json",
		"https://someone@claude.ai/client.json",
	]) {
		await expect(fetchClientMetadata(url), url).rejects.toThrow("unknown host");
	}
	expect(fetch).not.toHaveBeenCalled();
});

it.each([301, 302, 303, 307, 308])(
	"refuses a %i redirect from an app details page",
	async (status) => {
		// Even to the same host, because a redirect is never needed here.
		vi.mocked(fetch).mockResolvedValueOnce(
			new Response(null, { status, headers: { location: "https://claude.ai/other" } }),
		);
		await expect(fetchClientMetadata(CLAUDE_ID)).rejects.toThrow("redirect");
		// The redirect was handed to us, not followed on the way.
		expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.anything(), { redirect: "manual" });
	},
);

it("lets 304 Not Modified through, so sign-in still works when Better Auth checks its copy", async () => {
	const answers: Array<number> = [];
	// An ID that no other test uses, so Better Auth has no copy of its details yet.
	const clientId = "https://claude.ai/not-changed.json";
	const details = {
		client_id: clientId,
		client_name: "Claude",
		redirect_uris: [CLAUDE_CALLBACK],
		token_endpoint_auth_method: "none",
	};
	vi.mocked(fetch).mockImplementation(async (input, init) => {
		const unchanged = new Request(input, init).headers.get("if-none-match") === '"v1"';
		answers.push(unchanged ? 304 : 200);
		return unchanged
			? new Response(null, { status: 304 })
			: Response.json(details, { headers: { etag: '"v1"', "cache-control": "max-age=0" } });
	});
	await startConnecting(new Browser(), { clientId });
	// A day later the copy is too old to use without asking.
	vi.useFakeTimers({ now: Date.now() + 25 * 60 * 60 * 1000, toFake: ["Date"] });
	try {
		expect((await startConnecting(new Browser(), { clientId })).pathname).toBe("/sign-in");
	} finally {
		vi.useRealTimers();
	}
	expect(answers).toEqual([200, 304]);
});

it.each([
	["another site", { redirect_uri: "https://attacker.example/callback" }],
	["another page of the same site", { redirect_uri: `${CLAUDE_CALLBACK}/other` }],
	["an address with something added", { redirect_uri: `${CLAUDE_CALLBACK}?next=x` }],
])("never sends the code to %s", async (_name, { redirect_uri }) => {
	const query = new URLSearchParams({
		response_type: "code",
		client_id: CLAUDE_ID,
		redirect_uri,
		code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		code_challenge_method: "S256",
	});
	const response = await new Browser().send(`/api/auth/oauth2/authorize?${query}`);
	const answer = new URL(response.headers.get("location") ?? "", ORIGIN);
	expect(answer.origin + answer.pathname).toBe(`${ORIGIN}/api/auth/error`);
	expect(answer.searchParams.get("error")).toBe("invalid_redirect");
});

it.each([
	"http://app.example/callback",
	"javascript:alert(1)",
	"https://app.example/callback#part",
])("lets no app register the unsafe return address %s", async (redirectUri) => {
	const response = await new Browser().post("/oauth2/register", {
		client_name: "App",
		redirect_uris: [redirectUri],
		token_endpoint_auth_method: "none",
	});
	expect(response.status).toBe(400);
});

it("lets no other website sign in or read an answer in a user's browser", async () => {
	const response = await worker.fetch(
		new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}/api/auth/sign-in/email`, {
			method: "POST",
			headers: {
				origin: "https://attacker.example",
				"content-type": "application/json",
				"cf-connecting-ip": "192.0.2.1",
			},
			body: JSON.stringify({ email: newEmail(), password: PASSWORD }),
		}),
	);
	expect(response.status).toBe(403);
	expect(response.headers.has("access-control-allow-origin")).toBe(false);
});

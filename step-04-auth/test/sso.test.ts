import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
	Browser,
	exchangeCode,
	mockClaudeMetadata,
	newEmail,
	oauthQuery,
	ORIGIN,
	PASSWORD,
	readClaims,
	signUp,
	startConnecting,
} from "./oauth-client.ts";
import { callTool } from "./tool-call.ts";

const dns = vi.hoisted(() => ({
	lookup: vi.fn<() => Promise<Array<{ address: string }>>>(),
	resolveTxt: vi.fn<(name: string) => Promise<Array<Array<string>>>>(),
}));
vi.mock("node:dns/promises", () => dns);

// Acme's own sign-in service, as Okta or Entra ID would answer. It never goes online.
const ISSUER = "https://login.acme-supply.com";
const CLIENT_ID = "stockroom";
async function makeKeys() {
	const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
		"sign",
		"verify",
	]);
	if (!("privateKey" in keys)) {
		throw new Error("Expected a key pair");
	}
	return keys;
}
const keys = await makeKeys();

interface Person {
	sub: string;
	email: string;
}
// Who is sitting at the browser, and what the service gets wrong, if anything.
let person: Person;
let wrongClaims: { iss?: string; aud?: string; exp?: number };
let signingKey: CryptoKey;
let discovery: () => Response;

const encode = (value: string) =>
	btoa(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

async function makeIdToken(): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const claims = {
		iss: ISSUER,
		aud: CLIENT_ID,
		iat: now,
		exp: now + 300,
		name: "Bilal",
		// A role from outside must change nothing.
		role: "admin",
		...person,
		...wrongClaims,
	};
	const text = `${encode(JSON.stringify({ alg: "ES256", kid: "acme" }))}.${encode(JSON.stringify(claims))}`;
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		signingKey,
		new TextEncoder().encode(text),
	);
	return `${text}.${encode(String.fromCharCode(...new Uint8Array(signature)))}`;
}

async function answerAsAcme(url: URL): Promise<Response> {
	switch (url.pathname) {
		case "/.well-known/openid-configuration":
			return discovery();
		case "/keys": {
			const { kty, crv, x, y } = z
				.object({ kty: z.string(), crv: z.string(), x: z.string(), y: z.string() })
				.parse(await crypto.subtle.exportKey("jwk", keys.publicKey));
			return Response.json({ keys: [{ kty, crv, x, y, kid: "acme", alg: "ES256" }] });
		}
		case "/token":
			return Response.json({
				access_token: "acme-access-token",
				token_type: "Bearer",
				id_token: await makeIdToken(),
			});
		default:
			return new Response(null, { status: 404 });
	}
}

let domain: string;

beforeEach(() => {
	dns.lookup.mockResolvedValue([{ address: "93.184.215.14" }]);
	// A domain of its own for every test, because they share one database.
	domain = `${crypto.randomUUID()}.example`;
	person = { sub: crypto.randomUUID(), email: `bilal@${domain}` };
	wrongClaims = {};
	signingKey = keys.privateKey;
	discovery = () =>
		Response.json({
			issuer: ISSUER,
			authorization_endpoint: `${ISSUER}/authorize`,
			token_endpoint: `${ISSUER}/token`,
			jwks_uri: `${ISSUER}/keys`,
		});
	mockClaudeMetadata();
	const claude = vi.mocked(fetch).getMockImplementation();
	vi.mocked(fetch).mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url);
		return url.origin === ISSUER ? answerAsAcme(url) : (claude?.(input, init) ?? Response.error());
	});
});
afterEach(() => {
	vi.restoreAllMocks();
});

const form = () => ({ issuer: ISSUER, domain, clientId: CLIENT_ID, clientSecret: "acme-secret" });
const registeredSchema = z.object({ providerId: z.string(), domainVerificationToken: z.string() });

async function signUpAdmin() {
	const browser = new Browser();
	const email = newEmail();
	const response = await browser.post("/sign-up/email", {
		name: "Sana",
		email,
		password: PASSWORD,
	});
	expect(response.status).toBe(200);
	const { user } = z.object({ user: z.object({ id: z.string() }) }).parse(await response.json());
	return { browser, orgId: `personal-${user.id}` };
}

// Stands in for the DNS check, which has a test of its own.
function proveDomain() {
	return env.AUTH_DB.prepare("UPDATE ssoProvider SET domainVerified = 1 WHERE domain = ?")
		.bind(domain)
		.run();
}

// An admin whose company signs in with Acme.
async function setUpCompany({ proved = true } = {}) {
	const admin = await signUpAdmin();
	const response = await admin.browser.post("/sso/register", form());
	const text = await response.text();
	expect(response.status, text).toBe(200);
	const { providerId } = registeredSchema.parse(JSON.parse(text));
	if (proved) {
		await proveDomain();
	}
	return { ...admin, providerId };
}

// Goes to Acme and comes back, the way a browser does. Returns where the user ends up.
async function signInWithCompany(browser: Browser, signInUrl: URL): Promise<URL> {
	const toAcme = await browser.nextStep("/sign-in/sso", {
		email: person.email,
		oauth_query: oauthQuery(signInUrl),
	});
	expect(toAcme.origin + toAcme.pathname).toBe(`${ISSUER}/authorize`);
	const back = new URL(toAcme.searchParams.get("redirect_uri") ?? "");
	back.searchParams.set("code", "acme-code");
	back.searchParams.set("state", toAcme.searchParams.get("state") ?? "");
	const response = await browser.send(back.pathname + back.search, {
		headers: { accept: "text/html" },
	});
	expect(response.status, await response.clone().text()).toBe(302);
	return new URL(response.headers.get("location") ?? "", ORIGIN);
}

async function connectWithCompany() {
	const browser = new Browser();
	const next = await signInWithCompany(browser, await startConnecting(browser));
	expect(next.searchParams.get("error")).toBeNull();
	// Someone who allowed Claude before goes straight back to it.
	const callback =
		next.pathname === "/consent"
			? await browser.nextStep("/oauth2/consent", { accept: true, oauth_query: oauthQuery(next) })
			: next;
	return exchangeCode(callback);
}

async function expectRefused(error: string) {
	const browser = new Browser();
	const page = await signInWithCompany(browser, await startConnecting(browser));
	expect(page.pathname).toBe("/sign-in");
	expect(page.searchParams.get("error")).toBe(error);
	expect(await (await browser.send("/api/auth/get-session")).json()).toBeNull();
	// The page explains it, and still holds the app's request, so the user can try again.
	expect(await (await browser.send(page.pathname + page.search)).text()).toContain('role="alert"');
	return page;
}

const findUser = (email: string) =>
	env.AUTH_DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<string>("id");

it("signs staff in from Claude with their company account, as a member of that company", async () => {
	const { orgId } = await setUpCompany();
	const { access_token } = await connectWithCompany();
	const claims = readClaims(access_token);
	// The token is ours, for our own address. Acme's token never leaves this server.
	expect(claims).toMatchObject({ iss: `${ORIGIN}/api/auth`, org_id: orgId });
	expect([claims.aud].flat()).toEqual([`${ORIGIN}/mcp`]);

	expect((await callTool(access_token, "list_notes")).structuredContent).toEqual({ notes: [] });
	// Acme said "admin". Our own table says member, and only that counts.
	const refused = await callTool(access_token, "list_company_members");
	expect(refused.isError).toBe(true);
	expect(refused.content[0].text).toContain("role is member");

	// Signing in again finds the same person.
	expect(readClaims((await connectWithCompany()).access_token).sub).toBe(claims.sub);
});

it("stores none of the company's tokens", async () => {
	await setUpCompany();
	await connectWithCompany();
	const userId = await findUser(person.email);
	const { results } = await env.AUTH_DB.prepare(
		"SELECT idToken, accessToken, refreshToken FROM account WHERE userId = ?",
	)
		.bind(userId)
		.all();
	expect(results).toEqual([{ idToken: null, accessToken: null, refreshToken: null }]);
});

it("lets nobody sign in before the domain is proved", async () => {
	await setUpCompany({ proved: false });
	const response = await new Browser().post("/sign-in/sso", { email: person.email });
	expect(response.status).toBe(404);
});

it("refuses an email address from another domain", async () => {
	await setUpCompany();
	const { email } = person;
	person.email = newEmail();
	const outsider = person.email;
	const browser = new Browser();
	// The user types an address of the company, but its service then names someone else.
	const toAcme = await browser.nextStep("/sign-in/sso", { email });
	const back = new URL(toAcme.searchParams.get("redirect_uri") ?? "");
	back.searchParams.set("code", "acme-code");
	back.searchParams.set("state", toAcme.searchParams.get("state") ?? "");
	const response = await browser.send(back.pathname + back.search);
	expect(response.headers.get("location")).toContain("error=wrong_email_domain");
	expect(await findUser(outsider)).toBeNull();
});

it.each([
	["another service", { iss: "https://attacker.example" }],
	["another app", { aud: "another-app" }],
	["an hour ago", { exp: Math.floor(Date.now() / 1000) - 3600 }],
])("refuses a company token made for or by %s", async (_name, claims) => {
	await setUpCompany();
	wrongClaims = claims;
	vi.spyOn(console, "error").mockImplementation(() => {});
	await expectRefused("invalid_provider");
	expect(await findUser(person.email)).toBeNull();
});

it("refuses a company token that someone else signed", async () => {
	await setUpCompany();
	signingKey = (await makeKeys()).privateKey;
	vi.spyOn(console, "error").mockImplementation(() => {});
	await expectRefused("invalid_provider");
});

it("keeps someone out after an admin removed them, on /mcp and at the next sign-in", async () => {
	const { browser, providerId } = await setUpCompany();
	const { access_token } = await connectWithCompany();
	await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?")
		.bind(readClaims(access_token).sub)
		.run();
	await expect(callTool(access_token, "list_notes")).rejects.toThrow();
	await expectRefused("not_a_member");

	// Not even when the admin sets company sign-in up again, which makes every account new.
	await browser.post("/sso/delete-provider", { providerId });
	expect((await browser.post("/sso/register", form())).status).toBe(200);
	await proveDomain();
	await expectRefused("not_a_member");
});

it("never hands an account with a password to a company", async () => {
	const existing = new Browser();
	await signUp(existing, await startConnecting(existing), person.email);
	await setUpCompany();
	await expectRefused("account not linked");
});

it("lets nobody take a staff address with a password, by signing up or by a reset", async () => {
	await setUpCompany();
	const signUpAs = () =>
		new Browser().post("/sign-up/email", { name: "X", email: person.email, password: PASSWORD });
	const refused = await signUpAs();
	expect(refused.status).toBe(403);
	expect(await findUser(person.email)).toBeNull();

	await connectWithCompany();
	const before = vi.mocked(fetch).mock.calls.length;
	const reset = await new Browser().post("/request-password-reset", { email: person.email });
	// The same answer as always, but no email goes out.
	expect(reset.status).toBe(200);
	await scheduler.wait(50);
	expect(vi.mocked(fetch).mock.calls.length).toBe(before);
});

it("lets only an admin set up company sign-in, and only for their own company", async () => {
	expect((await new Browser().post("/sso/register", form())).status).toBe(401);

	const { browser, orgId } = await signUpAdmin();
	const other = await signUpAdmin();
	const elsewhere = await browser.post("/sso/register", { ...form(), organizationId: other.orgId });
	expect(elsewhere.status).toBe(400);

	await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ?")
		.bind(orgId)
		.run();
	expect((await browser.post("/sso/register", form())).status).toBe(403);
	expect(await (await browser.send("/company-sign-in")).text()).toContain("Only an admin");
	// None of these made our server call the address in the form.
	expect(fetch).not.toHaveBeenCalled();
});

it.each([
	["plain http", { issuer: "http://login.acme-supply.com" }],
	["this computer", { issuer: "https://127.0.0.1" }],
	["a private network", { issuer: "https://10.0.0.5" }],
	["a cloud's own metadata service", { issuer: "https://169.254.169.254" }],
	["two domains at once", { domain: "acme.example,other.example" }],
	["a SAML configuration", { samlConfig: { entryPoint: "https://acme.example" } }],
	["settings of the sender's own", { oidcConfig: { jwksEndpoint: "https://attacker.example" } }],
])("refuses to set up %s", async (_name, change) => {
	const { browser } = await signUpAdmin();
	expect((await browser.post("/sso/register", { ...form(), ...change })).status).toBe(400);
	expect(fetch).not.toHaveBeenCalled();
});

it.each([
	[
		"redirects",
		() => new Response(null, { status: 302, headers: { location: "https://10.0.0.5" } }),
	],
	["claims to be another one", () => Response.json({ issuer: "https://attacker.example" })],
])("refuses a sign-in service that %s", async (_name, answer) => {
	discovery = answer;
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const { browser } = await signUpAdmin();
	expect((await browser.post("/sso/register", form())).status).toBe(400);
});

it("refuses a sign-in service whose name points to a private address", async () => {
	dns.lookup.mockResolvedValue([{ address: "10.0.0.5" }]);
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const { browser } = await signUpAdmin();
	expect((await browser.post("/sso/register", form())).status).toBe(400);
	expect(fetch).not.toHaveBeenCalled();
});

it("shows the admin what to do, never shows the secret, and can remove it again", async () => {
	const { browser, providerId } = await setUpCompany({ proved: false });
	const page = async () => (await browser.send("/company-sign-in")).text();
	const waiting = await page();
	expect(waiting).toContain(`${ORIGIN}/api/auth/sso/callback/${providerId}`);
	expect(waiting).toContain(`_better-auth-token-${providerId}.${domain}`);
	expect(waiting).not.toContain("acme-secret");

	// A stranger can't see it, change it or remove it.
	const stranger = (await signUpAdmin()).browser;
	expect(await (await stranger.send("/company-sign-in")).text()).not.toContain(domain);
	for (const path of ["/sso/delete-provider", "/sso/verify-domain"]) {
		expect((await stranger.post(path, { providerId })).status, path).toBe(403);
	}
	expect(
		(await browser.post("/sso/update-provider", { providerId, domain: "x.example" })).status,
	).toBe(404);

	expect((await browser.post("/sso/delete-provider", { providerId })).status).toBe(200);
	expect(await page()).toContain("Issuer address");
});

it("only counts the domain as proved when its DNS holds our value", async () => {
	const { browser, providerId } = await setUpCompany({ proved: false });
	const page = await (await browser.send("/company-sign-in")).text();
	const [, value = ""] = /Value: <code>([^<]+)</.exec(page) ?? [];
	vi.spyOn(console, "warn").mockImplementation(() => {});

	dns.resolveTxt.mockResolvedValueOnce([["something else"]]);
	expect((await browser.post("/sso/verify-domain", { providerId })).status).toBe(502);
	expect((await new Browser().post("/sign-in/sso", { email: person.email })).status).toBe(404);

	dns.resolveTxt.mockResolvedValueOnce([[value]]);
	expect((await browser.post("/sso/verify-domain", { providerId })).status).toBe(204);
	expect(dns.resolveTxt).toHaveBeenLastCalledWith(`_better-auth-token-${providerId}.${domain}`);
	await connectWithCompany();
});

it("lets staff back in after the admin removed the setup and added it again", async () => {
	const { browser, providerId } = await setUpCompany();
	const first = readClaims((await connectWithCompany()).access_token);
	await browser.post("/sso/delete-provider", { providerId });
	expect((await browser.post("/sso/register", form())).status).toBe(200);
	await proveDomain();
	expect(readClaims((await connectWithCompany()).access_token)).toMatchObject({
		sub: first.sub,
		org_id: first.org_id,
	});
});

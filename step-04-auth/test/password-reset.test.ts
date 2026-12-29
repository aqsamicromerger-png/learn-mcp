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
	requestToken,
	signUp,
	startConnecting,
} from "./oauth-client.ts";
import { callTool } from "./tool-call.ts";

const NEW_PASSWORD = "a brand new password";
const emailSchema = z.object({
	from: z.string(),
	to: z.string(),
	subject: z.string(),
	text: z.string(),
});

// Stands in for Resend, so no test sends a real email. It keeps what it was asked to send.
let sent: Array<z.infer<typeof emailSchema>> = [];
let resendAnswer: () => Response;

beforeEach(() => {
	sent = [];
	resendAnswer = () => Response.json({ id: "email-1" });
	mockClaudeMetadata();
	const claude = vi.mocked(fetch).getMockImplementation();
	vi.mocked(fetch).mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		if (request.url !== "https://api.resend.com/emails") {
			return claude?.(input, init) ?? Response.error();
		}
		expect(request.headers.get("authorization")).toBe(`Bearer ${env.RESEND_API_KEY}`);
		sent.push(emailSchema.parse(await request.json()));
		return resendAnswer();
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function createUser(): Promise<string> {
	const email = newEmail();
	await signUp(new Browser(), await startConnecting(new Browser()), email);
	return email;
}

function askForLink(email: string, redirectTo = "/reset-password") {
	return new Browser().post("/request-password-reset", { email, redirectTo });
}

// Asks for a reset and returns the link from the email.
async function getLink(email: string): Promise<URL> {
	expect((await askForLink(email)).status).toBe(200);
	await vi.waitFor(() => expect(sent).toHaveLength(1));
	const [link = ""] = /https?:\/\/\S+/.exec(sent[0]?.text ?? "") ?? [];
	return new URL(link);
}

// Opens the link, the way a browser does, and returns where it ends up.
async function openLink(link: URL): Promise<URL> {
	const response = await new Browser().send(link.pathname + link.search);
	expect(response.status).toBe(302);
	return new URL(response.headers.get("location") ?? "", ORIGIN);
}

async function getResetToken(email: string): Promise<string> {
	return (await openLink(await getLink(email))).searchParams.get("token") ?? "";
}

function resetPassword(token: string, newPassword = NEW_PASSWORD) {
	return new Browser().post("/reset-password", { token, newPassword });
}

async function signInStatus(email: string, password: string): Promise<number> {
	return (await new Browser().post("/sign-in/email", { email, password })).status;
}

// Signs up a new user and connects Claude for them.
async function connect(email: string) {
	const browser = new Browser();
	const consent = await signUp(browser, await startConnecting(browser), email);
	const callback = await browser.nextStep("/oauth2/consent", {
		accept: true,
		oauth_query: oauthQuery(consent),
	});
	return { browser, tokens: await exchangeCode(callback) };
}

function refresh(refreshToken: string): Promise<Response> {
	return requestToken({ grant_type: "refresh_token", refresh_token: refreshToken });
}

async function getSession(browser: Browser) {
	const response = await browser.send("/api/auth/get-session");
	return response.json<{ user: object } | null>();
}

it("links the sign-in page to the forgot password page, and keeps the app's request", async () => {
	const browser = new Browser();
	const signIn = await startConnecting(browser);
	const page = await (await browser.send(signIn.pathname + signIn.search)).text();
	const [, href = ""] = /href="(\/forgot-password[^"]*)"/.exec(page) ?? [];
	const forgot = new URL(href.replaceAll("&#38;", "&"), ORIGIN);
	expect(forgot.search).toBe(signIn.search);

	const response = await browser.send(forgot.pathname + forgot.search);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-security-policy")).toMatch(/script-src 'nonce-/);
	expect(await response.text()).toContain('data-action="forgot-password"');
});

it("emails a link that lets the user choose a new password", async () => {
	const email = await createUser();
	const link = await getLink(email);
	expect(sent[0]).toMatchObject({ to: email, from: env.EMAIL_FROM });
	expect(link.origin).toBe(ORIGIN);

	const reset = await openLink(link);
	expect(reset.origin + reset.pathname).toBe(`${ORIGIN}/reset-password`);
	const page = await new Browser().send(reset.pathname + reset.search);
	expect(page.status).toBe(200);
	expect(await page.text()).toContain('data-action="reset-password"');

	expect((await resetPassword(reset.searchParams.get("token") ?? "")).status).toBe(200);
	expect(await signInStatus(email, PASSWORD)).toBe(401);
	expect(await signInStatus(email, NEW_PASSWORD)).toBe(200);
});

it("gives the same answer for an unknown email address, and sends nothing", async () => {
	const known = await askForLink(await createUser());
	await vi.waitFor(() => expect(sent).toHaveLength(1));
	const unknown = await askForLink(newEmail());
	expect(unknown.status).toBe(known.status);
	expect(await unknown.json()).toEqual(await known.json());
	expect(sent).toHaveLength(1);
});

it("accepts a link only once", async () => {
	const email = await createUser();
	const link = await getLink(email);
	const token = (await openLink(link)).searchParams.get("token") ?? "";
	expect((await resetPassword(token)).status).toBe(200);
	const again = await resetPassword(token, "another new password");
	expect(again.status).toBe(400);
	expect(await again.json()).toMatchObject({ code: "INVALID_TOKEN" });
	expect(await signInStatus(email, NEW_PASSWORD)).toBe(200);

	// Opening the used link again leads to a page that offers a new one.
	const reopened = await openLink(link);
	expect(reopened.searchParams.get("error")).toBe("INVALID_TOKEN");
	const page = await new Browser().send(reopened.pathname + reopened.search);
	expect(page.status).toBe(400);
	expect(await page.text()).toContain("Send a new link");
});

it("keeps no usable reset token in the database", async () => {
	const token = await getResetToken(await createUser());
	const { results } = await env.AUTH_DB.prepare("SELECT * FROM verification").all();
	expect(results.length).toBeGreaterThan(0);
	expect(JSON.stringify(results)).not.toContain(token);
});

it("refuses a link after one hour", async () => {
	const email = await createUser();
	const token = await getResetToken(email);
	vi.useFakeTimers({ now: Date.now() + 61 * 60 * 1000, toFake: ["Date"] });
	expect((await resetPassword(token)).status).toBe(400);
	vi.useRealTimers();
	expect(await signInStatus(email, PASSWORD)).toBe(200);
});

it("refuses a made-up token, and a password that is too short", async () => {
	expect((await resetPassword("made-up")).status).toBe(400);
	const email = await createUser();
	const token = await getResetToken(email);
	expect((await resetPassword(token, "short")).status).toBe(400);
	// The refused password didn't use up the link.
	expect((await resetPassword(token)).status).toBe(200);
});

it("never sends the user, or the token, to another site", async () => {
	const response = await askForLink(await createUser(), "https://attacker.example/steal");
	expect(response.status).toBe(403);
	expect(sent).toEqual([]);
});

it("signs the user out everywhere, and leaves other users and all notes alone", async () => {
	const email = newEmail();
	const user = await connect(email);
	const other = await connect(newEmail());
	const note = { title: "Keep me", body: "Still here.", category: "call" };
	await callTool(user.tokens.access_token, "create_note", note);
	expect(await getSession(user.browser)).not.toBeNull();

	expect((await resetPassword(await getResetToken(email))).status).toBe(200);
	expect(await getSession(user.browser)).toBeNull();
	expect((await refresh(user.tokens.refresh_token)).status).toBe(400);
	const { structuredContent } = await callTool(user.tokens.access_token, "list_notes");
	expect(structuredContent?.notes).toMatchObject([{ title: note.title }]);

	expect(await getSession(other.browser)).not.toBeNull();
	expect((await refresh(other.tokens.refresh_token)).status).toBe(200);
});

it("logs why Resend refused, without the address, the link or the key", async () => {
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	resendAnswer = () =>
		Response.json(
			{ name: "validation_error", message: "You can only send to owner@example.com" },
			{ status: 403 },
		);
	const email = await createUser();
	// The user sees the usual answer, so a failure doesn't show that the account exists.
	const link = await getLink(email);
	await vi.waitFor(() => expect(logged).toHaveBeenCalled());
	const log = logged.mock.calls.flat().map(String).join(" ");
	expect(log).toContain("403 validation_error");
	const token = link.pathname.split("/").at(-1) ?? "";
	for (const secret of [email, "owner@example.com", token, env.RESEND_API_KEY]) {
		expect(log).not.toContain(secret);
	}
});

it("stops someone who asks for many links", async () => {
	const browser = new Browser();
	const statuses = [];
	for (let attempt = 0; attempt < 4; attempt++) {
		// One after the other, because the limit counts them in order.
		const { status } = await browser.post("/request-password-reset", { email: newEmail() });
		statuses.push(status);
	}
	expect(statuses).toEqual([200, 200, 200, 429]);
});

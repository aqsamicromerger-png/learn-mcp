import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";
import worker from "../src/index.ts";

export const ORIGIN = env.BETTER_AUTH_URL;
export const CLAUDE_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
export const PASSWORD = "correct horse battery";
// A PKCE pair: the app keeps the first value secret and sends its hash when it starts.
const VERIFIER = "a-long-random-value-that-only-the-app-knows-0123456789";

const nextStepSchema = z.object({ redirect: z.literal(true), url: z.string() });
const tokenSchema = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
	expires_in: z.number(),
});

const claimsSchema = z.looseObject({ sub: z.string(), aud: z.unknown(), org_id: z.string() });

// The web's own spelling of base64, which tokens and PKCE hashes use.
function toBase64Url(bytes: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

// Reads what a token says, without checking its signature.
export function readClaims(token: string) {
	const [, payload = ""] = token.split(".");
	const json = atob(payload.replaceAll("-", "+").replaceAll("_", "/"));
	return claimsSchema.parse(JSON.parse(json));
}

// One browser: it keeps its cookies between requests.
export class Browser {
	#cookies = new Map<string, string>();

	async send(path: string, init: RequestInit<IncomingRequestCfProperties> = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set("cookie", [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; "));
		headers.set("origin", ORIGIN);
		// Every test is a new visitor, so the rate limits of one don't stop another.
		headers.set("cf-connecting-ip", this.address);
		const request = new Request<unknown, IncomingRequestCfProperties>(new URL(path, ORIGIN), {
			redirect: "manual",
			...init,
			headers,
		});
		const response = await worker.fetch(request);
		for (const cookie of response.headers.getSetCookie()) {
			const [pair = ""] = cookie.split(";");
			const split = pair.indexOf("=");
			this.#cookies.set(pair.slice(0, split), pair.slice(split + 1));
		}
		return response;
	}

	readonly address = `2001:db8:${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}::1`;

	post(path: string, body: unknown): Promise<Response> {
		return this.send(`/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	}

	async nextStep(path: string, body: unknown): Promise<URL> {
		const response = await this.post(path, body);
		const text = await response.text();
		expect(response.status, text).toBe(200);
		return new URL(nextStepSchema.parse(JSON.parse(text)).url, ORIGIN);
	}
}

export const newEmail = () => `${crypto.randomUUID()}@example.com`;
export const oauthQuery = (url: URL) => url.search.slice(1);

export async function startConnecting(
	browser: Browser,
	{ clientId = CLAUDE_ID, callback = CLAUDE_CALLBACK, scope = "notes offline_access" } = {},
) {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: callback,
		scope,
		state: "abc",
		resource: `${ORIGIN}/mcp`,
		code_challenge: toBase64Url(hash),
		code_challenge_method: "S256",
	});
	const response = await browser.send(`/api/auth/oauth2/authorize?${query}`);
	expect(response.status, await response.text()).toBe(302);
	return new URL(response.headers.get("location") ?? "", ORIGIN);
}

export function signUp(browser: Browser, signInUrl: URL, email = newEmail()) {
	return browser.nextStep("/sign-up/email", {
		name: "Sana",
		email,
		password: PASSWORD,
		oauth_query: oauthQuery(signInUrl),
	});
}

export function requestToken(fields: Record<string, string>): Promise<Response> {
	return new Browser().send("/api/auth/oauth2/token", {
		method: "POST",
		body: new URLSearchParams({ client_id: CLAUDE_ID, resource: `${ORIGIN}/mcp`, ...fields }),
	});
}

export async function getToken(fields: Record<string, string>) {
	const response = await requestToken(fields);
	const text = await response.text();
	expect(response.status, text).toBe(200);
	return tokenSchema.parse(JSON.parse(text));
}

export function exchangeCode(callback: URL) {
	return getToken({
		grant_type: "authorization_code",
		code: callback.searchParams.get("code") ?? "",
		code_verifier: VERIFIER,
		redirect_uri: CLAUDE_CALLBACK,
	});
}

// The tests never go online. This stands in for the page where Claude describes itself.
export function mockClaudeMetadata(): void {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		expect(new Request(input).url).toBe(CLAUDE_ID);
		return Response.json({
			client_id: CLAUDE_ID,
			client_name: "Claude",
			client_uri: "https://claude.ai",
			redirect_uris: [CLAUDE_CALLBACK],
			grant_types: [
				"authorization_code",
				"refresh_token",
				"urn:ietf:params:oauth:grant-type:jwt-bearer",
			],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		});
	});
}

/** Signs up a new user, connects Claude for them, and returns the token Claude gets. */
export async function connectNewUser(scope?: string): Promise<string> {
	const browser = new Browser();
	const consent = await signUp(browser, await startConnecting(browser, { scope }));
	const callback = await browser.nextStep("/oauth2/consent", {
		accept: true,
		oauth_query: oauthQuery(consent),
	});
	return (await exchangeCode(callback)).access_token;
}

/** Adds the user with this email address to a new company, as a member. Returns its ID. */
export async function addToNewCompany(email: string, name: string): Promise<string> {
	const id = `shop-${crypto.randomUUID()}`;
	const now = new Date().toISOString();
	await env.AUTH_DB.batch([
		env.AUTH_DB.prepare(
			"INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
		).bind(id, name, id, now),
		env.AUTH_DB.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) SELECT ?, ?, id, 'member', ? FROM user WHERE email = ?",
		).bind(id, id, now, email),
	]);
	return id;
}

/** Connects Claude for someone in several companies, and picks this one. */
export async function connectToCompany(browser: Browser, company: string): Promise<string> {
	const choose = await startConnecting(browser);
	await browser.post("/organization/set-active", { organizationId: company });
	const consent = await browser.nextStep("/oauth2/continue", {
		postLogin: true,
		oauth_query: oauthQuery(choose),
	});
	const callback = await browser.nextStep("/oauth2/consent", {
		accept: true,
		oauth_query: oauthQuery(consent),
	});
	return (await exchangeCode(callback)).access_token;
}

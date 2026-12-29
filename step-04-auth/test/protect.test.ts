import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { Caller } from "../src/auth/protect.ts";
import { callerSchema, getCaller, protectMcp } from "../src/auth/protect.ts";
import worker from "../src/index.ts";
import { connectNewUser, mockClaudeMetadata, ORIGIN, readClaims } from "./oauth-client.ts";
import { toolCall } from "./tool-call.ts";

const METADATA_URL = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;

// A server with one tool, which only repeats who the server says is calling. It shows
// what a real tool gets, without adding a test tool to the real server.
const handleWithTestTool = protectMcp(
	createMcpHandler(() => {
		const server = new McpServer({ name: "test", version: "1.0.0" });
		server.registerTool(
			"who_is_calling",
			{ inputSchema: z.looseObject({}) },
			(_input, context) => ({
				content: [{ type: "text", text: JSON.stringify(getCaller(context)) }],
			}),
		);
		return server;
	}),
);

async function whoIsCalling(token: string, args?: Record<string, string>): Promise<Caller> {
	const response = await handleWithTestTool(toolCall(token, args));
	const text = await response.text();
	expect(response.status, text).toBe(200);
	const reply = z
		.object({ result: z.object({ content: z.tuple([z.object({ text: z.string() })]) }) })
		.parse(JSON.parse(text));
	return callerSchema.parse(JSON.parse(reply.result.content[0].text));
}

function setRole(userId: string, role: string) {
	return env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ?")
		.bind(role, userId)
		.run();
}

beforeEach(mockClaudeMetadata);
afterEach(() => {
	vi.restoreAllMocks();
});

it("answers 401 without a token, and says where to read how to sign in", async () => {
	const response = await worker.fetch(toolCall(undefined, {}, "list_notes"));
	expect(response.status).toBe(401);
	const challenge = response.headers.get("www-authenticate");
	expect(challenge).toMatch(/^Bearer /);
	expect(challenge).toContain(`resource_metadata="${METADATA_URL}"`);
	expect(challenge).toContain('scope="notes"');

	// The address in the answer really works, so an app can follow it.
	const metadata = await worker.fetch(
		new Request<unknown, IncomingRequestCfProperties>(METADATA_URL),
	);
	expect(await metadata.json()).toMatchObject({ resource: `${ORIGIN}/mcp` });
});

it("locks every method on /mcp, not only tool calls", async () => {
	for (const method of ["GET", "POST", "DELETE", "PUT"]) {
		const request = new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}/mcp`, { method });
		expect((await worker.fetch(request)).status, method).toBe(401);
	}
});

it("refuses a token that was changed, or that nobody issued", async () => {
	const token = await connectNewUser();
	const [header = "", , signature = ""] = token.split(".");
	const claims = { ...readClaims(token), org_id: "someone-elses-company" };
	const forged = `${header}.${btoa(JSON.stringify(claims)).replaceAll("=", "")}.${signature}`;
	for (const bad of [forged, "not-a-token"]) {
		const response = await worker.fetch(toolCall(bad, {}, "list_notes"));
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain(METADATA_URL);
	}
});

it("refuses a real token when it comes in the address, or from another website", async () => {
	const token = await connectNewUser();
	const inAddress = new URL(`${ORIGIN}/mcp`);
	inAddress.searchParams.set("access_token", token);
	const withoutHeader = toolCall(undefined, {}, "list_notes");
	expect(
		(
			await worker.fetch(
				new Request<unknown, IncomingRequestCfProperties>(inAddress, withoutHeader),
			)
		).status,
	).toBe(401);

	const fromWebsite = toolCall(token, {}, "list_notes");
	fromWebsite.headers.set("origin", "https://attacker.example");
	expect((await worker.fetch(fromWebsite)).status).toBe(403);
});

it("refuses a token that has run out", async () => {
	const token = await connectNewUser();
	vi.useFakeTimers({ now: Date.now() + 11 * 60 * 1000, toFake: ["Date"] });
	try {
		expect((await worker.fetch(toolCall(token, {}, "list_notes"))).status).toBe(401);
	} finally {
		vi.useRealTimers();
	}
});

it("answers 403 to a token without the notes permission", async () => {
	const response = await worker.fetch(
		toolCall(await connectNewUser("offline_access"), {}, "list_notes"),
	);
	expect(response.status).toBe(403);
	expect(response.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
});

it("gives a tool the user, company and role, whatever the tool's input says", async () => {
	const token = await connectNewUser();
	const { sub, org_id } = readClaims(token);
	const input = { userId: "someone-else", orgId: "another-company", role: "admin" };
	await setRole(sub, "member");
	expect(await whoIsCalling(token, input)).toEqual({ userId: sub, orgId: org_id, role: "member" });
});

it("keeps two users apart when they call at the same time", async () => {
	const tokens = [await connectNewUser(), await connectNewUser()];
	const callers = await Promise.all(tokens.map((token) => whoIsCalling(token)));
	expect(callers.map(({ userId }) => userId)).toEqual(tokens.map((token) => readClaims(token).sub));
});

it("uses a changed role, and a removal, on the next request with the same token", async () => {
	const token = await connectNewUser();
	const { sub } = readClaims(token);
	expect(await whoIsCalling(token)).toMatchObject({ role: "admin" });

	await setRole(sub, "member");
	expect(await whoIsCalling(token)).toMatchObject({ role: "member" });
	await setRole(sub, "member,admin");
	expect(await whoIsCalling(token)).toMatchObject({ role: "admin" });

	await setRole(sub, "a-role-we-do-not-know");
	expect((await handleWithTestTool(toolCall(token))).status).toBe(403);
	await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(sub).run();
	const removed = await handleWithTestTool(toolCall(token));
	expect(removed.status).toBe(403);
	expect(await removed.text()).toContain("not a member of this company");
});

it("lets a browser ask first, and read why it was refused", async () => {
	const headers = { host: new URL(ORIGIN).host, origin: "http://localhost:6274" };
	const ask = new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}/mcp`, {
		method: "OPTIONS",
		headers,
	});
	const allowed = await worker.fetch(ask);
	expect(allowed.status).toBe(200);
	expect(allowed.headers.get("access-control-allow-headers")).toContain("Authorization");
	const refused = await worker.fetch(toolCall());
	expect(refused.headers.get("access-control-allow-origin")).toBe("*");
	expect(refused.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
});

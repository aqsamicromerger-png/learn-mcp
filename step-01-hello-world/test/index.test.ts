import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { z } from "zod";

const PROTOCOL_VERSION = "2026-07-28";

// The parts of an MCP reply that these tests look at.
const replySchema = z.object({
	id: z.number(),
	result: z.looseObject({
		tools: z.array(z.looseObject({ name: z.string() })).optional(),
		content: z.array(z.object({ type: z.string(), text: z.string() })).optional(),
		structuredContent: z.record(z.string(), z.string()).optional(),
		isError: z.boolean().optional(),
	}),
});

interface ToolCall {
	name?: string;
	arguments?: Record<string, string>;
}

// Sends one MCP request to the Worker, the way Claude or ChatGPT would.
async function send(method: string, params: ToolCall = {}, id = 1) {
	const headers = new Headers({
		// A real client always sends Host. This call skips the network, so we add it.
		host: "localhost",
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": PROTOCOL_VERSION,
		"mcp-method": method,
	});
	// A tool call also names its tool in a header.
	if (params.name) {
		headers.set("mcp-name", params.name);
	}

	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			// There is no handshake, so every request says who is calling and what it supports.
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientInfo": { name: "smoke-test", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});

	const body = await response.text();
	expect(response.status, body).toBe(200);
	const reply = replySchema.parse(JSON.parse(body));
	// The id ties a reply to its request, so a wrong id means we got someone else's reply.
	expect(reply.id).toBe(id);
	return reply.result;
}

function callTool(name: string, args: Record<string, string>, id?: number) {
	return send("tools/call", { name, arguments: args }, id);
}

it("describes itself at /mcp when a client asks with server/discover", async () => {
	const result = await send("server/discover");
	expect(JSON.stringify(result)).toContain("learn-mcp-step-01");
	expect(JSON.stringify(result)).toContain(PROTOCOL_VERSION);
});

it("lists both tools", async () => {
	const { tools } = await send("tools/list");
	expect(tools?.map((tool) => tool.name).toSorted()).toEqual(["get_time", "greet"]);
});

it("greets a person by name", async () => {
	const result = await callTool("greet", { name: "  Aqsa " });
	expect(result.structuredContent).toEqual({ greeting: "Hello, Aqsa! Nice to meet you." });
});

it("refuses an empty name", async () => {
	const result = await callTool("greet", { name: "   " });
	expect(result.isError).toBe(true);
	expect(result.structuredContent).toBeUndefined();
});

it("tells the time in a chosen timezone", async () => {
	const { structuredContent } = await callTool("get_time", { timezone: "Asia/Karachi" });
	expect(structuredContent?.timezone).toBe("Asia/Karachi");
	expect(structuredContent?.local_time).toContain("GMT+5");
	// The ISO time must be the real current time, give or take a minute.
	const difference = Date.now() - Date.parse(structuredContent?.utc_time ?? "");
	expect(Math.abs(difference)).toBeLessThan(60_000);
});

it("uses UTC when no timezone is given", async () => {
	const { structuredContent } = await callTool("get_time", {});
	expect(structuredContent?.timezone).toBe("UTC");
	expect(structuredContent?.local_time).toContain("UTC");
});

it("explains how to fix an unknown timezone", async () => {
	const result = await callTool("get_time", { timezone: "Lahore" });
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain('Unknown timezone "Lahore"');
	expect(result.content?.[0]?.text).toContain("Asia/Karachi");
});

it("keeps 20 simultaneous greetings apart", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `Customer ${index + 1}`);

	// Promise.all sends every request before waiting for any reply, so they overlap.
	// One call at a time would never show data leaking between users.
	const results = await Promise.all(
		names.map((name, index) => callTool("greet", { name }, index + 1)),
	);

	// Exact matches, because "Customer 1" is also part of "Customer 10".
	for (const [index, name] of names.entries()) {
		const greeting = `Hello, ${name}! Nice to meet you.`;
		expect(results[index]?.content).toEqual([{ type: "text", text: greeting }]);
		expect(results[index]?.structuredContent).toEqual({ greeting });
	}
});

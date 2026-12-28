import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

const PROTOCOL_VERSION = "2026-07-28";
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const PRICE_LIST_NOTE = {
	title: "Ali at Karachi Foods",
	body: "Wants a price list on Friday.",
	category: "call",
};

// The parts of an MCP reply that these tests look at.
const replySchema = z.object({
	id: z.number(),
	result: z.looseObject({
		tools: z
			.array(z.looseObject({ name: z.string(), annotations: z.record(z.string(), z.unknown()) }))
			.optional(),
		content: z.array(z.object({ type: z.string(), text: z.string() })).optional(),
		structuredContent: z.record(z.string(), z.unknown()).optional(),
		isError: z.boolean().optional(),
	}),
});

const savedSchema = z.object({
	id: z.uuid(),
	title: z.string(),
	category: z.string(),
	created_at: z.iso.datetime(),
});
const pageSchema = z.object({
	notes: z.array(z.strictObject(savedSchema.shape)),
	next_cursor: z.string().optional(),
});

type ToolArguments = Record<string, string | number | undefined>;

interface ToolCall {
	name?: string;
	arguments?: ToolArguments;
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

function callTool(name: string, args: ToolArguments, id?: number) {
	return send("tools/call", { name, arguments: args }, id);
}

async function createNote(args: ToolArguments = PRICE_LIST_NOTE, id?: number) {
	const result = await callTool("create_note", args, id);
	expect(result.isError, result.content?.[0]?.text).toBeFalsy();
	return savedSchema.parse(result.structuredContent);
}

// Every test starts with no notes, so none depends on what another one saved.
beforeEach(async () => {
	const { keys } = await env.NOTES.list();
	await Promise.all(keys.map(({ name }) => env.NOTES.delete(name)));
});

it("describes itself at /mcp when a client asks with server/discover", async () => {
	const result = await send("server/discover");
	expect(JSON.stringify(result)).toContain("learn-mcp-step-02");
	expect(JSON.stringify(result)).toContain(PROTOCOL_VERSION);
});

it("lists the four note tools with the right safety hints", async () => {
	const { tools } = await send("tools/list");
	const hints = Object.fromEntries(tools?.map((tool) => [tool.name, tool.annotations]) ?? []);
	const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
	expect(hints).toEqual({
		list_notes: readOnly,
		get_note: readOnly,
		create_note: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false,
		},
		delete_note: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
			openWorldHint: false,
		},
	});
});

it("creates, reads, lists and deletes a note", async () => {
	const created = await callTool("create_note", {
		...PRICE_LIST_NOTE,
		title: "  Ali at Karachi Foods ",
	});
	const saved = savedSchema.parse(created.structuredContent);
	expect(saved).toMatchObject({ title: PRICE_LIST_NOTE.title, category: "call" });
	expect(Math.abs(Date.now() - Date.parse(saved.created_at))).toBeLessThan(60_000);
	expect(created.content?.[0]?.text).toContain(saved.id);

	const read = await callTool("get_note", { id: saved.id });
	expect(read.structuredContent).toEqual({ ...saved, body: PRICE_LIST_NOTE.body });
	expect(read.content?.[0]?.text).toContain(PRICE_LIST_NOTE.body);
	expect(read.content?.[0]?.text).toContain(saved.id);

	// An exact match also proves that the list leaves out the body.
	const listed = await callTool("list_notes", {});
	expect(listed.structuredContent).toEqual({ notes: [saved] });
	expect(listed.content?.[0]?.text).toBe(`- ${saved.title} (call), ID ${saved.id}`);

	const deleted = await callTool("delete_note", { id: saved.id });
	expect(deleted.structuredContent).toEqual({ id: saved.id, title: saved.title });
	expect(deleted.content?.[0]?.text).toContain(`Deleted the note "${saved.title}"`);

	const after = await callTool("list_notes", {});
	expect(after.structuredContent).toEqual({ notes: [] });
	expect(after.content?.[0]?.text).toBe("No notes found.");
	expect((await callTool("get_note", { id: saved.id })).isError).toBe(true);
});

it("reaches every note exactly once, page by page", async () => {
	const saved = await Promise.all(
		Array.from({ length: 5 }, (_, index) =>
			createNote({ ...PRICE_LIST_NOTE, title: `Note ${index + 1}` }, index + 1),
		),
	);

	const pageSizes: Array<number> = [];
	const seen: Array<string> = [];
	let cursor: string | undefined;
	do {
		// Each page needs the cursor from the one before, so these calls can't overlap.
		const result = await callTool("list_notes", { limit: 2, cursor });
		const page = pageSchema.parse(result.structuredContent);
		if (page.next_cursor !== undefined) {
			expect(result.content?.[0]?.text).toContain(page.next_cursor);
		}
		pageSizes.push(page.notes.length);
		seen.push(...page.notes.map((note) => note.id));
		cursor = page.next_cursor;
	} while (cursor !== undefined && pageSizes.length < 10);

	expect(pageSizes).toEqual([2, 2, 1]);
	expect(seen.toSorted()).toEqual(saved.map((note) => note.id).toSorted());
});

it.each([
	["an empty title", "create_note", { ...PRICE_LIST_NOTE, title: "   " }],
	["a title over 100 characters", "create_note", { ...PRICE_LIST_NOTE, title: "a".repeat(101) }],
	["a body over 2000 characters", "create_note", { ...PRICE_LIST_NOTE, body: "a".repeat(2001) }],
	["an unknown category", "create_note", { ...PRICE_LIST_NOTE, category: "email" }],
	["a missing body", "create_note", { title: "Ali", category: "call" }],
	["a limit over 50", "list_notes", { limit: 51 }],
])("refuses %s in %s", async (_problem, tool, args) => {
	const result = await callTool(tool, args);
	expect(result.isError).toBe(true);
	expect(result.structuredContent).toBeUndefined();
	// Nothing may be saved when the input is refused.
	expect((await env.NOTES.list()).keys).toEqual([]);
});

it.each([
	["get_note", { id: "note-1" }],
	["get_note", {}],
	["delete_note", { id: "Ali's note" }],
	["delete_note", {}],
])("%s with the input %j says how to find a real ID", async (tool, args) => {
	const result = await callTool(tool, args);
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain("Use list_notes to find the note's ID");
});

it("names the allowed categories when one is wrong", async () => {
	const result = await callTool("create_note", { ...PRICE_LIST_NOTE, category: "email" });
	for (const category of ["call", "meeting", "follow_up", "other"]) {
		expect(result.content?.[0]?.text).toContain(`"${category}"`);
	}
});

it.each(["get_note", "delete_note"])("%s explains how to find a missing note", async (tool) => {
	const result = await callTool(tool, { id: UNKNOWN_ID });
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain(UNKNOWN_ID);
	expect(result.content?.[0]?.text).toContain("list_notes");
});

it("explains what to do when KV refuses a cursor", async () => {
	// The simulated KV accepts any cursor, so this test makes it fail as the real one can.
	const list = vi.spyOn(env.NOTES, "list").mockRejectedValueOnce(new Error("invalid cursor"));
	const result = await callTool("list_notes", { cursor: "not-a-cursor" });
	expect(list).toHaveBeenCalledOnce();
	list.mockRestore();
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain("Call list_notes without a cursor");
});

// Each tool must turn a storage failure into advice, and keep KV's own words to our logs.
it.each([
	["list_notes", {}, "list", "Try again in a moment"],
	["get_note", { id: UNKNOWN_ID }, "get", "Try again in a moment"],
	["create_note", PRICE_LIST_NOTE, "put", "check with list_notes before you save it again"],
	["delete_note", { id: UNKNOWN_ID }, "get", "safe to call delete_note again"],
] as const)("%s says what to do when storage fails", async (tool, args, method, advice) => {
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	const kv = vi.spyOn(env.NOTES, method).mockRejectedValueOnce(new Error("KV internal detail"));
	const result = await callTool(tool, args);
	expect(kv).toHaveBeenCalledOnce();
	expect(logged).toHaveBeenCalledOnce();
	kv.mockRestore();
	logged.mockRestore();
	expect(result.isError).toBe(true);
	expect(result.content?.[0]?.text).toContain(advice);
	expect(result.content?.[0]?.text).not.toContain("KV internal detail");
});

it("still lists the good notes when one is damaged", async () => {
	const saved = await createNote();
	await env.NOTES.put(`note:${UNKNOWN_ID}`, "{}", { metadata: {} });

	const listed = await callTool("list_notes", {});
	expect(listed.isError).toBeFalsy();
	expect(listed.structuredContent).toEqual({ notes: [saved] });
	expect(listed.content?.[0]?.text).toContain("stored data is damaged: 1");

	const read = await callTool("get_note", { id: UNKNOWN_ID });
	expect(read.isError).toBe(true);
	expect(read.content?.[0]?.text).toContain("Could not read the note");
});

it("keeps 20 simultaneous new notes apart", async () => {
	const titles = Array.from({ length: 20 }, (_, index) => `Customer ${index + 1}`);

	// Promise.all sends every request before waiting for any reply, so they overlap.
	// One call at a time would never show data leaking between users.
	const saved = await Promise.all(
		titles.map((title, index) =>
			createNote({ ...PRICE_LIST_NOTE, title, body: `Body for ${title}` }, index + 1),
		),
	);

	expect(saved.map((note) => note.title)).toEqual(titles);
	expect(new Set(saved.map((note) => note.id)).size).toBe(20);

	// What was stored must match too, not only the replies.
	const read = await Promise.all(
		saved.map((note, index) => callTool("get_note", { id: note.id }, index + 1)),
	);
	expect(read.map((result) => result.structuredContent?.body)).toEqual(
		titles.map((title) => `Body for ${title}`),
	);
});

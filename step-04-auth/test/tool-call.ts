import { z } from "zod";
import worker from "../src/index.ts";
import { ORIGIN } from "./oauth-client.ts";

type ToolArguments = Record<string, string | number>;

const replySchema = z.object({
	result: z.object({
		content: z.tuple([z.object({ text: z.string() })]),
		structuredContent: z.record(z.string(), z.json()).optional(),
		isError: z.boolean().optional(),
	}),
});

interface Params {
	name?: string;
	arguments?: ToolArguments;
	uri?: string;
}

// One MCP request, the way Claude or ChatGPT sends it.
function mcpRequest(token: string | undefined, method: string, params: Params) {
	const headers = new Headers({
		host: new URL(ORIGIN).host,
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": "2026-07-28",
		"mcp-method": method,
	});
	const target = params.name ?? params.uri;
	if (target !== undefined) {
		headers.set("mcp-name", target);
	}
	if (token !== undefined) {
		headers.set("authorization", `Bearer ${token}`);
	}
	return new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}/mcp`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: {
				...params,
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

export function toolCall(token?: string, args: ToolArguments = {}, name = "who_is_calling") {
	return mcpRequest(token, "tools/call", { name, arguments: args });
}

/** Calls a tool of the real server as the user this token belongs to. */
export async function callTool(token: string, name: string, args?: ToolArguments) {
	const response = await worker.fetch(toolCall(token, args, name));
	return replySchema.parse(await response.json()).result;
}

/** The whole answer as text, whether it is a result or an error. */
export async function listResources(token: string): Promise<string> {
	return (await worker.fetch(mcpRequest(token, "resources/list", {}))).text();
}
export async function readResource(token: string, uri: string): Promise<string> {
	return (await worker.fetch(mcpRequest(token, "resources/read", { uri }))).text();
}

import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerNoteTools } from "./notes.ts";

// Builds a fresh server for every request. One Worker copy answers many users at
// once, and their requests would collide if they shared a server.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
	registerNoteTools(server);
	return server;
}

// Created once, when the Worker starts. That is safe because the handler holds no
// request data: it only knows how to call createServer.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
	fetch(request, env, ctx): Promise<Response> {
		return handleMcp(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;

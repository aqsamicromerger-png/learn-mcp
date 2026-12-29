import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { auth } from "./auth/index.ts";
import { handlePage } from "./auth/pages.ts";
import { protectMcp } from "./auth/protect.ts";
import { registerMemberTools } from "./members.ts";
import { registerNoteTools } from "./notes.ts";
import { registerNotePrompts } from "./prompts.ts";
import { registerNoteResources } from "./resources.ts";

// Builds a fresh server for every request. One Worker copy answers many users at
// once, and their requests would collide if they shared a server.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });
	// Tells the clients listening on this handler to fetch the resource list again. Other
	// users' clients hear it too, but it says nothing about whose list changed.
	registerNoteTools(server, () => handleMcp.notify.resourcesChanged());
	registerMemberTools(server);
	registerNoteResources(server);
	registerNotePrompts(server);
	return server;
}

// Created once, when the Worker starts. That is safe because the handler holds no
// request data: it only knows how to call createServer.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });
const handleProtectedMcp = protectMcp(handleMcp);

export default {
	async fetch(request): Promise<Response> {
		const { pathname } = new URL(request.url);
		// Better Auth answers its own routes, and the pages where AI apps read how to sign in.
		if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
			return auth.handler(request);
		}
		// The only way to the tools. Nothing else in this file may call handleMcp.
		if (pathname === "/mcp") {
			return handleProtectedMcp(request);
		}
		return (await handlePage(request)) ?? new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;

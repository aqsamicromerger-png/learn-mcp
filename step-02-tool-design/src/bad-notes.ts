import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// DELIBERATELY BAD: a learning example, never registered in index.ts. Do not copy it.
// It does the same job as create_note in notes.ts. COMPARISON.md explains each mistake.
export function registerBadTool(server: McpServer): void {
	server.registerTool(
		// Mistake 1: a vague name. Process what?
		"process",
		{
			// Mistake 2: no title and no description, so the model has to guess.
			// Mistake 3: a loose schema. Any value fits, so no mistake is caught here.
			inputSchema: z.object({ data: z.any() }),
			// Mistake 4: no annotations, so the app isn't told that this tool writes.
		},
		async ({ data }) => {
			await env.NOTES.put(`note:${crypto.randomUUID()}`, JSON.stringify(data));
			// Mistake 5: no ID and no structured content, so the model can't use the note next.
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}

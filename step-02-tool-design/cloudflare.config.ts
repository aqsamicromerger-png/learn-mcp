import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-02",
		// The day this step was created, in UTC. Cloudflare rejects a date in the future.
		compatibilityDate: "2026-12-26",
		entrypoint,
		env: {
			// The KV namespace learn-mcp-step-02-notes. Its ID is not a secret.
			// Local runs and tests need no ID, because they use a simulated KV on this computer.
			NOTES: bindings.kv({ id: "33102dc2a2c14ddfb4d737b08f7ba0d0" }),
		},
		// Logs only. The template also turns on traces and issues, which may cost money.
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
});

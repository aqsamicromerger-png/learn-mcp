import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-03",
		// The day this step was created, in UTC. Cloudflare rejects a date in the future.
		compatibilityDate: "2026-12-27",
		entrypoint,
		env: {
			// The KV namespace learn-mcp-step-03-notes. Its ID is not a secret.
			// Local runs and tests need no ID, because they use a simulated KV on this computer.
			NOTES: bindings.kv({ id: "75ddb81a8b8c40a7b3871c9ad42788b0" }),
		},
		// Logs only. The template also turns on traces and issues, which may cost money.
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
});

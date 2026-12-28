import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-01",
		// The day this step was created, in UTC. Cloudflare rejects a date in the future.
		compatibilityDate: "2026-12-26",
		entrypoint,
		// Logs only. The template also turns on traces and issues, which may cost money.
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
});

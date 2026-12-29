import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Where the server runs. Sign-in only works at the address that is set here.
const LIVE_URL = "https://learn-mcp-step-04.aqsa-mcp-27.workers.dev";
const LOCAL_URL = "http://localhost:5173";

// cf dev uses the mode "development". A build or a deploy uses "production".
export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live.
		name: "learn-mcp-step-04",
		// The day this step was created, in UTC. Cloudflare rejects a date in the future.
		compatibilityDate: "2026-12-28",
		entrypoint,
		env: {
			// The KV namespace learn-mcp-step-04-notes. Its ID is not a secret.
			// Local runs and tests need no ID, because they use a simulated KV on this computer.
			NOTES: bindings.kv({ id: "84050dde0a134fc49388b848721e1298" }),
			// The D1 database learn-mcp-step-04-auth. It holds sign-in data only: users, sessions
			// and companies. Its ID is not a secret.
			AUTH_DB: bindings.d1({ id: "ca489167-d2cd-40ea-8422-80ffc11863c5" }),
			BETTER_AUTH_URL: bindings.text(mode === "development" ? LOCAL_URL : LIVE_URL),
			// Signs the sign-in cookies. The value is never in this file: it is a Worker secret
			// once deployed, and in .dev.vars locally.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Sends the password reset emails through Resend. A secret too, never in this file.
			RESEND_API_KEY: bindings.secret(),
			// Resend's own test sender. It only delivers to the address that the Resend account
			// belongs to. To reach every user, verify a domain at Resend and use an address on it.
			EMAIL_FROM: bindings.text("Stockroom Notes <onboarding@resend.dev>"),
		},
		// Logs only. The template also turns on traces and issues, which may cost money.
		observability: {
			enabled: true,
			logs: { enabled: true },
		},
	},
}));

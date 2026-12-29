import type { D1Migration } from "cloudflare:test";
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

declare global {
	namespace Cloudflare {
		interface Env {
			// Only exists in tests: the files in migrations/, read by vitest.config.ts.
			TEST_MIGRATIONS: Array<D1Migration>;
		}
	}
}

// Each test file gets its own empty database, so the tables are created here first.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);

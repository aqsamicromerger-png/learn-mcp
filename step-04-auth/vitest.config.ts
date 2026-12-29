import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig(async () => ({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					// Tests never use the real secret, and don't need a .dev.vars file.
					BETTER_AUTH_SECRET: "only-for-tests-0123456789-0123456789",
					RESEND_API_KEY: "only-for-tests",
					TEST_MIGRATIONS: await readD1Migrations("migrations"),
				},
			},
		}),
	],
	test: { setupFiles: ["test/setup.ts"] },
}));

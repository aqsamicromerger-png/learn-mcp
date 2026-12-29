import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createAuthOptions } from "./src/auth/options.ts";

// Only for Better Auth's command-line tool, never for the Worker. The tool compares the
// tables our plugins need with this empty database, and writes the SQL that creates them:
//   npx auth@1.7.32 generate --config auth.config.ts --output migrations/0001_auth.sql
export const auth = betterAuth(
	createAuthOptions({
		database: new DatabaseSync(":memory:"),
		baseURL: "http://localhost",
		secret: "only-for-generating-the-tables-not-a-real-secret",
		countCompanies: () => Promise.resolve(0),
		sendResetEmail: () => Promise.resolve(),
		disconnectApps: () => Promise.resolve(),
		runInBackground: () => {},
	}),
);

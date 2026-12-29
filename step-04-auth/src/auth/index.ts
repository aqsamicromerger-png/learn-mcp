import { env, waitUntil } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { sendResetEmail } from "./email.ts";
import { createAuthOptions } from "./options.ts";

async function countCompanies(userId: string): Promise<number> {
	const count = await env.AUTH_DB.prepare("SELECT count(*) AS total FROM member WHERE userId = ?")
		.bind(userId)
		.first<number>("total");
	return count ?? 0;
}

// Someone who signs in through their company has no password. A reset would give them one,
// and with it a way in that the company can't close.
async function hasPassword(userId: string): Promise<boolean> {
	const found = await env.AUTH_DB.prepare(
		"SELECT 1 AS found FROM account WHERE userId = ? AND providerId = 'credential'",
	)
		.bind(userId)
		.first("found");
	return found !== null;
}

// Without its refresh token an app can't get a new access token, so it has to ask the user
// to sign in again. An access token it already has still works until it runs out, at most
// ten minutes later.
async function disconnectApps(userId: string): Promise<void> {
	await env.AUTH_DB.prepare("DELETE FROM oauthRefreshToken WHERE userId = ?").bind(userId).run();
}

export const auth = betterAuth(
	createAuthOptions({
		database: env.AUTH_DB,
		baseURL: env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
		countCompanies,
		sendResetEmail: async ({ id, email }, url) => {
			if (await hasPassword(id)) {
				await sendResetEmail({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }, email, url);
			}
		},
		disconnectApps,
		runInBackground: waitUntil,
	}),
);

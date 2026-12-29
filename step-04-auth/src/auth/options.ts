import type { DatabaseSync } from "node:sqlite";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { adminAc, memberAc } from "better-auth/plugins/organization/access";
import { fetchClientMetadata, isKnownAppUrl } from "./client-metadata.ts";
import { addNewStaff, startSessionInCompany } from "./company.ts";
import { applySsoRules, checkUserInfo } from "./sso.ts";

// The one permission an app can ask for.
export const NOTES_SCOPE = "notes";

interface AuthSettings {
	/** D1 in the Worker. The command-line tool uses an empty SQLite database instead. */
	database: D1Database | DatabaseSync;
	/** The server's public address, without a path. */
	baseURL: string;
	secret: string;
	/** How many companies a user belongs to. */
	countCompanies: (userId: string) => Promise<number>;
	/** Emails a user the link to choose a new password, if they sign in with one. */
	sendResetEmail: (user: { id: string; email: string }, url: string) => Promise<void>;
	/** Closes every app connection of a user. */
	disconnectApps: (userId: string) => Promise<void>;
	/** Finishes work after the answer has gone out. */
	runInBackground: (work: Promise<unknown>) => void;
}

function requireCompany(id: unknown): string {
	if (typeof id !== "string" || id === "") {
		throw new Error("This sign-in has no company");
	}
	return id;
}

// These settings are separate from the Worker, because Better Auth's command-line tool
// also reads them (auth.config.ts) to work out which tables the plugins need.
export function createAuthOptions({
	database,
	baseURL,
	secret,
	countCompanies,
	sendResetEmail,
	disconnectApps,
	runInBackground,
}: AuthSettings) {
	return {
		appName: "Stockroom Notes",
		database,
		baseURL,
		secret,
		emailAndPassword: {
			enabled: true,
			sendResetPassword: ({ user, url }) => sendResetEmail(user, url),
			resetPasswordTokenExpiresIn: 60 * 60,
			// Someone may reset a password because it was stolen. So a reset signs the user out
			// everywhere: this ends the browser sessions, and the next line the connected apps.
			revokeSessionsOnPasswordReset: true,
			onPasswordReset: ({ user }) => disconnectApps(user.id),
		},
		// Keeps only a hash of each reset link's token in D1, so a copy of the database can't be
		// used to take over an account.
		verification: { storeInDatabase: true, storeIdentifier: "hashed" },
		// Slows down password guessing. The counts are in D1, because one Worker copy's
		// memory doesn't see the attempts that reach the other copies.
		rateLimit: {
			enabled: true,
			storage: "database",
			customRules: {
				"/sign-in/email": { window: 60, max: 10 },
				"/sign-up/email": { window: 60, max: 5 },
				"/oauth2/register": { window: 60, max: 5 },
				"/request-password-reset": { window: 60, max: 3 },
				"/reset-password": { window: 60, max: 5 },
				"/sign-in/sso": { window: 60, max: 10 },
				"/sso/register": { window: 60, max: 5 },
				"/sso/verify-domain": { window: 60, max: 10 },
			},
		},
		advanced: {
			// Cloudflare sets this header itself, so a caller can't fake it.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
			// The reset email is sent after the answer. If the page waited for it, a slower
			// answer would tell a stranger which email addresses have an account.
			backgroundTasks: { handler: runInBackground },
		},
		// The jwt plugin's own route hands out session tokens signed with the same key as
		// access tokens. We don't use it, so it stays closed. The same goes for changing a
		// company's sign-in (remove it and add it again) and for SAML.
		disabledPaths: ["/token", "/sso/update-provider", "/sso/saml2/sp/metadata"],
		user: { validateUserInfo: checkUserInfo },
		hooks: { before: applySsoRules },
		// Keeps the company's tokens out of our database at later sign-ins too.
		account: { updateAccountOnSignIn: false },
		databaseHooks: {
			user: { create: addNewStaff.user },
			account: { create: addNewStaff.account },
			session: { create: { before: startSessionInCompany } },
		},
		plugins: [
			// Signs access tokens and publishes the public keys that check them.
			jwt({ disableSettingJwtHeader: true }),
			// Companies, their members and the two roles.
			organization({
				roles: { admin: adminAc, member: memberAc },
				creatorRole: "admin",
				allowUserToCreateOrganization: false,
				disableOrganizationDeletion: true,
				// Email addresses aren't checked yet, so nobody can join a company by signing up
				// with an address that was invited.
				requireEmailVerificationOnInvitation: true,
			}),
			// Lets a company's staff sign in with the company's own service, such as Okta or
			// Microsoft Entra ID. It only says who someone is: company.ts gives them their role.
			sso({
				domainVerification: { enabled: true },
				organizationProvisioning: { disabled: true },
			}),
			// The OAuth server: it signs a user in for an AI app and gives the app a token.
			mcp({
				// Tokens are made for this address only, and work nowhere else.
				resource: `${baseURL}/mcp`,
				loginPage: "/sign-in",
				consentPage: "/consent",
				// offline_access lets an app renew its token, so the user doesn't have to sign in
				// again when it runs out after ten minutes.
				scopes: [NOTES_SCOPE, "offline_access"],
				accessTokenExpiresIn: 10 * 60,
				// A person always signs in. There is no way in for a program on its own.
				grantTypes: ["authorization_code", "refresh_token"],
				// Lets our consent page look up which app is asking.
				allowPublicClientPrelogin: true,
				// The fallback for apps that can't use a metadata document. The spec still allows
				// it, but anyone can register under any name this way, so the consent page says so.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				// Accepts tools that run on your own computer, such as the MCP Inspector.
				clientRegistrationDefaultApplicationType: "infer",
				postLogin: {
					page: "/select-company",
					// Someone in several companies picks one each time they connect an app.
					shouldRedirect: async ({ user, session, isContinuation }) =>
						isContinuation
							? typeof session.activeOrganizationId !== "string"
							: (await countCompanies(user.id)) > 1,
					// Ties the consent, and every token that comes from it, to that company.
					consentReferenceId: ({ session }) => requireCompany(session.activeOrganizationId),
				},
				customAccessTokenClaims: ({ referenceId }) => ({ org_id: requireCompany(referenceId) }),
			}),
			// Lets Claude and ChatGPT identify themselves with a metadata document.
			cimd({
				fetchClientMetadataResource: fetchClientMetadata,
				isMetadataDocumentUrlAllowed: isKnownAppUrl,
				metadataProfile: "mcp-2026-07-28",
			}),
		],
	} satisfies BetterAuthOptions;
}

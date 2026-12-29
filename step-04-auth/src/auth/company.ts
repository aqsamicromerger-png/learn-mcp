import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { getSsoProvider } from "./sso.ts";

type DatabaseHooks = NonNullable<BetterAuthOptions["databaseHooks"]>;
type UserHooks = NonNullable<NonNullable<DatabaseHooks["user"]>["create"]>;
type AccountHooks = NonNullable<NonNullable<DatabaseHooks["account"]>["create"]>;
type SessionHooks = NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>;
type BeforeSession = NonNullable<NonNullable<SessionHooks["create"]>["before"]>;
type Adapter = NonNullable<Parameters<BeforeSession>[1]>["context"]["adapter"];

// Returns a company of this user, and creates a personal one if they have none.
// D1 can't undo a half-finished job here, so a crash could leave a company without its
// member. The fixed IDs make it safe to run again: it only adds what is missing.
async function ensureCompany(adapter: Adapter, userId: string): Promise<string> {
	const membership = await adapter.findOne<{ organizationId: string }>({
		model: "member",
		where: [{ field: "userId", value: userId }],
	});
	if (membership !== null) {
		return membership.organizationId;
	}

	const id = `personal-${userId}`;
	const createdAt = new Date();
	const company = await adapter.findOne({
		model: "organization",
		where: [{ field: "id", value: id }],
	});
	if (company === null) {
		await adapter.create({
			model: "organization",
			data: { id, name: "Personal company", slug: id, createdAt },
			forceAllowId: true,
		});
	}
	await adapter.create({
		model: "member",
		data: { id, organizationId: id, userId, role: "admin", createdAt },
		forceAllowId: true,
	});
	return id;
}

// The requests that just created a user. An entry disappears with its request, so nothing is
// kept in memory between requests.
const createdUserNow = new WeakSet<object>();

// Puts someone in their company when they sign in through it for the first time. They are
// always a member. Only our own admins make someone an admin, never the company's service.
export const addNewStaff = {
	user: {
		before: async (user, context) => {
			if (context === null || (await getSsoProvider(context)) === null) {
				return;
			}
			createdUserNow.add(context);
			// The company proved that it owns the email domain, and checkUserInfo compared it.
			return { data: { ...user, emailVerified: true } };
		},
	},
	account: {
		before: async (account, context) => {
			const provider = context && (await getSsoProvider(context));
			// Not for someone we already know: if they are no member, our admin removed them.
			if (context && provider && createdUserNow.has(context)) {
				await context.context.adapter.create({
					model: "member",
					data: {
						organizationId: provider.organizationId,
						userId: account.userId,
						role: "member",
						createdAt: new Date(),
					},
				});
			}
			// A company's own tokens only prove who someone is. We never use them again, so they
			// are not stored, and an AI app never gets them: it gets a token that we made.
			return { data: { ...account, idToken: null, accessToken: null, refreshToken: null } };
		},
	},
} satisfies { user: UserHooks; account: AccountHooks };

// Runs before a new session is saved, so nobody is ever signed in without a company.
export const startSessionInCompany: BeforeSession = async (session, context) => {
	if (context === null) {
		throw new Error("A session can only be created by a request");
	}
	const { adapter } = context.context;
	const provider = await getSsoProvider(context);
	if (provider === null) {
		const activeOrganizationId = await ensureCompany(adapter, session.userId);
		return { data: { ...session, activeOrganizationId } };
	}
	// Someone our admin removed doesn't come back by signing in again.
	const { organizationId } = provider;
	const membership = await adapter.findOne({
		model: "member",
		where: [
			{ field: "userId", value: session.userId },
			{ field: "organizationId", value: organizationId },
		],
	});
	if (membership === null) {
		throw new APIError("FORBIDDEN", { code: "not_a_member" });
	}
	return { data: { ...session, activeOrganizationId: organizationId } };
};

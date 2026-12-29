import {
	computeDiscoveryUrl,
	fetchDiscoveryDocument,
	selectTokenEndpointAuthMethod,
	validateDiscoveryDocument,
} from "@better-auth/sso";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { z } from "zod";

type UserOptions = NonNullable<BetterAuthOptions["user"]>;
type CheckUserInfo = NonNullable<UserOptions["validateUserInfo"]>;
type Context = Parameters<CheckUserInfo>[1];
type Adapter = Context["context"]["adapter"];

// A company's own sign-in service, as we stored it. Only the parts that our rules need.
const providerSchema = z.object({
	providerId: z.string(),
	organizationId: z.string(),
	domain: z.string(),
	domainVerified: z.coerce.boolean(),
});

const httpsUrl = z.url({ protocol: /^https$/ });

// What a company's admin fills in. Nothing else is accepted, so nobody can add a setting
// we didn't think about, such as a SAML configuration.
const registrationSchema = z.strictObject({
	issuer: httpsUrl.max(300),
	// One exact domain. The people of a subdomain need a registration of their own.
	domain: z
		.string()
		.trim()
		.toLowerCase()
		.max(253)
		.regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/),
	clientId: z.string().trim().min(1).max(300),
	clientSecret: z.string().trim().min(1).max(500),
});

// The addresses we use, from the description that every OpenID Connect service publishes.
const serviceSchema = z.object({
	authorization_endpoint: httpsUrl,
	token_endpoint: httpsUrl,
	jwks_uri: httpsUrl,
});

const signInSchema = z.strictObject({
	email: z.email().max(254),
	oauth_query: z.string().max(4000).optional(),
});

const emailDomain = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

async function findProvider(adapter: Adapter, field: string, value: string) {
	const row = await adapter.findOne({ model: "ssoProvider", where: [{ field, value }] });
	return row === null ? null : providerSchema.parse(row);
}

// The company sign-in for a domain. Anyone can type a domain into the form, so one only
// counts after its owner has proved it in DNS.
async function findVerifiedProvider(adapter: Adapter, domain: string) {
	const row = await adapter.findOne({
		model: "ssoProvider",
		where: [
			{ field: "domain", value: domain },
			{ field: "domainVerified", value: true },
		],
	});
	return row === null ? null : providerSchema.parse(row);
}

// The provider that is signing someone in right now, or null for any other way of signing in.
export async function getSsoProvider(context: Context) {
	if (context.path !== "/sso/callback/:providerId") {
		return null;
	}
	const provider = await findProvider(
		context.context.adapter,
		"providerId",
		String(context.params?.providerId),
	);
	if (provider === null) {
		throw new APIError("FORBIDDEN", { code: "sso_not_found" });
	}
	return provider;
}

// Runs before a user is created, and each time someone signs in through their company.
export const checkUserInfo: CheckUserInfo = async ({ user, source }, context) => {
	const domain = emailDomain(user.email ?? "");
	if (source.method === "email-password") {
		// Otherwise someone could take a colleague's address before they sign in for the first time.
		return (await findVerifiedProvider(context.context.adapter, domain)) === null
			? undefined
			: {
					error: "use_company_sign_in",
					errorDescription: "This email address belongs to a company. Use company sign-in.",
				};
	}
	const provider = await getSsoProvider(context);
	// A company speaks for its own domain only. Without this, any company could sign in as
	// someone from another one.
	return provider?.domainVerified && provider.domain === domain
		? undefined
		: { error: "wrong_email_domain" };
};

// Reads the sign-in service's own description, so the admin doesn't have to copy its
// addresses. Better Auth refuses private addresses and redirects.
async function discover(issuer: string) {
	const document = await fetchDiscoveryDocument(computeDiscoveryUrl(issuer), 5000)
		.then((found) => {
			validateDiscoveryDocument(found, issuer);
			return found;
		})
		.catch((error: unknown) => {
			console.warn("Could not read a company's sign-in service", error);
			return null;
		});
	const service = serviceSchema.safeParse(document);
	if (document === null || !service.success) {
		throw new APIError("BAD_REQUEST", {
			message: "Could not read this sign-in service. Check the issuer address.",
		});
	}
	return {
		authorizationEndpoint: service.data.authorization_endpoint,
		tokenEndpoint: service.data.token_endpoint,
		jwksEndpoint: service.data.jwks_uri,
		tokenEndpointAuthentication: selectTokenEndpointAuthMethod(document),
	};
}

async function prepareRegistration(context: Context) {
	const session = await getSessionFromCtx<Record<string, never>, { activeOrganizationId: string }>(
		context,
	);
	if (session === null) {
		throw new APIError("UNAUTHORIZED", { message: "Sign in first." });
	}
	// The company comes from the session, never from the form. Checked before we fetch
	// anything, so only an admin can make this server call another one.
	const organizationId = session.session.activeOrganizationId;
	const { adapter } = context.context;
	const member = await adapter.findOne<{ role: string }>({
		model: "member",
		where: [
			{ field: "userId", value: session.user.id },
			{ field: "organizationId", value: organizationId },
		],
	});
	if (!member?.role.split(",").includes("admin")) {
		throw new APIError("FORBIDDEN", { message: "Only an admin of the company can do this." });
	}
	if ((await findProvider(adapter, "organizationId", organizationId)) !== null) {
		throw new APIError("BAD_REQUEST", { message: "Company sign-in is already set up." });
	}
	const form = registrationSchema.safeParse(context.body);
	if (!form.success) {
		throw new APIError("BAD_REQUEST", {
			message: "Check the form: an https:// issuer and one domain, such as acme.com.",
		});
	}
	const { issuer, domain, clientId, clientSecret } = form.data;
	return {
		providerId: `sso-${crypto.randomUUID()}`,
		organizationId,
		domain,
		oidcConfig: {
			clientId,
			clientSecret,
			pkce: true,
			// Not offline_access: we only need to know who this is, not to act for them later.
			scopes: ["openid", "email", "profile"],
			// Already done here. Better Auth's own discovery would first want this address in
			// trustedOrigins, and that would also trust it with our sign-in pages.
			skipDiscovery: true,
			...(await discover(issuer)),
		},
	};
}

async function prepareSignIn(context: Context) {
	const form = signInSchema.safeParse(context.body);
	if (!form.success) {
		throw new APIError("BAD_REQUEST", { message: "Enter your work email address." });
	}
	const { email, oauth_query } = form.data;
	const provider = await findVerifiedProvider(context.context.adapter, emailDomain(email));
	if (provider === null) {
		throw new APIError("NOT_FOUND", {
			message: "Company sign-in is not set up for this email address.",
		});
	}
	return {
		providerId: provider.providerId,
		callbackURL: "/sign-in",
		// Back to the same page, with the AI app's request, so the user can try again.
		errorCallbackURL: oauth_query === undefined ? "/sign-in" : `/sign-in?${oauth_query}`,
	};
}

// Runs before every request to Better Auth. For these two it checks what was sent, and
// adds the settings that the sender doesn't get to choose.
export const applySsoRules = createAuthMiddleware(async (context) => {
	switch (context.path) {
		case "/sso/register":
			return { context: { body: await prepareRegistration(context) } };
		case "/sign-in/sso":
			return { context: { body: await prepareSignIn(context) } };
		default:
			return;
	}
});

import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { ServerContext } from "@modelcontextprotocol/server";
import type { StatelessMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { auth } from "./index.ts";
import { NOTES_SCOPE } from "./options.ts";

export const callerSchema = z.object({
	userId: z.string().min(1),
	/** The company the user chose when they connected the app. */
	orgId: z.string().min(1),
	role: z.enum(["admin", "member"]),
});
/** Who is making this request. Every part is checked before a tool runs. */
export type Caller = z.infer<typeof callerSchema>;

// The parts of a verified token that we use. azp is the app the token was made for.
const claimsSchema = z.object({
	sub: z.string().min(1),
	org_id: z.string().min(1),
	azp: z.string().min(1),
	scope: z.string(),
	exp: z.number(),
});

// The role is not in the token, because a token stays valid for ten minutes. Looking it up
// each time means that removing or demoting someone works on their very next request.
async function findRole(userId: string, orgId: string): Promise<Caller["role"] | null> {
	const stored = await env.AUTH_DB.prepare(
		"SELECT role FROM member WHERE userId = ? AND organizationId = ?",
	)
		.bind(userId, orgId)
		.first<string>("role");
	// Better Auth stores several roles as "admin,member". A role we don't know gives no access.
	const roles = stored?.split(",") ?? [];
	return callerSchema.shape.role.options.find((role) => roles.includes(role)) ?? null;
}

// Not a 401: signing in again would give a token for the same company, and fail again.
function notAMember(): Response {
	return Response.json(
		{
			jsonrpc: "2.0",
			id: null,
			error: {
				code: -32_000,
				message:
					"You are not a member of this company any more. Ask its admin to add you, or remove this connector and connect again with another company.",
			},
		},
		{ status: 403 },
	);
}

// Puts a lock in front of the MCP handler. Without a valid token the answer is 401, with
// the address where the app can read how to sign in. Without the notes scope it is 403.
export function protectMcp(handler: StatelessMcpHandler): (request: Request) => Promise<Response> {
	const handleWithToken = requireMcpAuth(
		auth,
		async (request, verifiedClaims) => {
			const claims = claimsSchema.parse(verifiedClaims);
			const role = await findRole(claims.sub, claims.org_id);
			if (role === null) {
				return notAMember();
			}
			const caller: Caller = { userId: claims.sub, orgId: claims.org_id, role };
			return handler.fetch(request, {
				authInfo: {
					// Tools need to know who is calling, never the token itself, so it stops here.
					token: "",
					clientId: claims.azp,
					scopes: claims.scope.split(" "),
					expiresAt: claims.exp,
					extra: { caller },
				},
			});
		},
		// Only accepts tokens made for this exact address.
		{ resource: `${env.BETTER_AUTH_URL}/mcp`, requiredScopes: [NOTES_SCOPE] },
	);

	return async (request) => {
		// Before a browser sends a token it asks, without one, whether it may. That answer
		// holds no data, and the handler never runs a tool for it.
		if (request.method === "OPTIONS") {
			return handler.fetch(request);
		}
		const response = await handleWithToken(request);
		if (response.headers.has("access-control-allow-origin")) {
			return response;
		}
		// Lets an MCP client that runs in a browser read why it was refused.
		const readable = new Response(response.body, response);
		readable.headers.set("access-control-allow-origin", "*");
		return readable;
	};
}

// Tells a tool, resource or prompt who is calling. Always use this, and never take a user
// or company ID as input: the model writes the input, so it could name someone else.
export function getCaller(context: ServerContext): Caller {
	return callerSchema.parse(context.http?.authInfo?.extra?.caller);
}

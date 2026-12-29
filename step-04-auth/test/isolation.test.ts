import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
	addToNewCompany,
	Browser,
	connectNewUser,
	connectToCompany,
	mockClaudeMetadata,
	newEmail,
	readClaims,
	signUp,
	startConnecting,
} from "./oauth-client.ts";
import { callTool, listResources, readResource } from "./tool-call.ts";

const SECRET_NOTE = { title: "Secret deal", body: "Ten percent off.", category: "call" };

async function createNote(token: string): Promise<string> {
	const { structuredContent } = await callTool(token, "create_note", SECRET_NOTE);
	return String(structuredContent?.id);
}

function setRole(token: string, role: string) {
	return env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ?")
		.bind(role, readClaims(token).sub)
		.run();
}

beforeEach(mockClaudeMetadata);
afterEach(() => {
	vi.restoreAllMocks();
});

it("saves each note under its company and user", async () => {
	const token = await connectNewUser();
	const id = await createNote(token);
	const { sub, org_id } = readClaims(token);
	const { keys } = await env.NOTES.list({ prefix: `org:${org_id}:` });
	expect(keys.map(({ name }) => name)).toEqual([`org:${org_id}:user:${sub}:note:${id}`]);
});

it("never lets one user read, list or delete another user's note", async () => {
	const owner = await connectNewUser();
	const stranger = await connectNewUser();
	const id = await createNote(owner);

	for (const tool of ["get_note", "delete_note"]) {
		const refused = await callTool(stranger, tool, { id });
		expect(refused.isError, tool).toBe(true);
		// The same answer as for a note that doesn't exist, so it gives nothing away.
		expect(refused.content[0].text).toContain(`No note has the ID ${id}`);
	}
	expect((await callTool(stranger, "list_notes")).structuredContent).toEqual({ notes: [] });
	expect(await listResources(stranger)).not.toContain(id);
	expect(await readResource(stranger, `note://${id}`)).not.toContain(SECRET_NOTE.body);

	// The owner still reaches it every way, so the checks above really tested the note.
	expect((await callTool(owner, "get_note", { id })).structuredContent?.body).toBe(
		SECRET_NOTE.body,
	);
	expect(await listResources(owner)).toContain(id);
	expect(await readResource(owner, `note://${id}`)).toContain(SECRET_NOTE.body);
});

it("shows no one else's notes, whatever KV does with a cursor", async () => {
	const owner = await connectNewUser();
	await createNote(owner);
	const { sub, org_id } = readClaims(owner);
	const others = await env.NOTES.list({ prefix: `org:${org_id}:user:${sub}:` });
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(env.NOTES, "list").mockResolvedValueOnce(others);

	const result = await callTool(await connectNewUser(), "list_notes", { cursor: "stolen" });
	expect(result.isError).toBe(true);
	expect(JSON.stringify(result)).not.toContain(SECRET_NOTE.title);
});

it("keeps colleagues' notes, and one user's notes in two companies, apart", async () => {
	const email = newEmail();
	const browser = new Browser();
	await signUp(browser, await startConnecting(browser), email);
	const shop = await addToNewCompany(email, "Karachi Foods");
	const inShop = await connectToCompany(browser, shop);
	const { sub } = readClaims(inShop);
	const atHome = await connectToCompany(browser, `personal-${sub}`);
	expect(readClaims(atHome).sub).toBe(sub);

	const id = await createNote(inShop);
	expect((await callTool(atHome, "get_note", { id })).isError).toBe(true);

	// A colleague in the same company, even its admin, doesn't see it either.
	const adminEmail = newEmail();
	const adminBrowser = new Browser();
	await signUp(adminBrowser, await startConnecting(adminBrowser), adminEmail);
	await env.AUTH_DB.prepare(
		"INSERT INTO member (id, organizationId, userId, role, createdAt) SELECT ?, ?, id, 'admin', ? FROM user WHERE email = ?",
	)
		.bind(crypto.randomUUID(), shop, new Date().toISOString(), adminEmail)
		.run();
	const admin = await connectToCompany(adminBrowser, shop);
	expect(readClaims(admin).org_id).toBe(shop);
	expect((await callTool(admin, "get_note", { id })).isError).toBe(true);
	expect((await callTool(admin, "list_notes")).structuredContent).toEqual({ notes: [] });

	// The admin does see who is in the shop, page by page, and nobody from elsewhere.
	const outsider = newEmail();
	await signUp(new Browser(), await startConnecting(new Browser()), outsider);
	const first = await callTool(admin, "list_company_members", { limit: 1 });
	const second = await callTool(admin, "list_company_members", {
		limit: 1,
		cursor: String(first.structuredContent?.next_cursor),
	});
	expect(second.structuredContent).not.toHaveProperty("next_cursor");
	const both = `${first.content[0].text}\n${second.content[0].text}`;
	expect(both).toContain(`${email} (member)`);
	expect(both).toContain(`${adminEmail} (admin)`);
	expect(both).not.toContain(outsider);
});

it("answers a member with a 403 from the admin tool, right after a demotion too", async () => {
	const token = await connectNewUser();
	expect((await callTool(token, "list_company_members")).isError).toBeFalsy();

	await setRole(token, "member");
	const refused = await callTool(token, "list_company_members");
	expect(refused.isError).toBe(true);
	expect(refused.content[0].text).toContain("403 Forbidden");
	expect(refused.content[0].text).toContain("ask an admin");
	expect(refused.structuredContent).toBeUndefined();
});

it("says what to do when the member list can't be loaded", async () => {
	const token = await connectNewUser();
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	// Only this tool's query fails. The sign-in check before it still works.
	const prepare = env.AUTH_DB.prepare.bind(env.AUTH_DB);
	vi.spyOn(env.AUTH_DB, "prepare").mockImplementation((query) => {
		if (query.includes("JOIN user")) {
			throw new Error("D1 internal detail");
		}
		return prepare(query);
	});
	const result = await callTool(token, "list_company_members");
	expect(logged).toHaveBeenCalledOnce();
	expect(result.isError).toBe(true);
	expect(result.content[0].text).toContain("Try again in a moment");
	expect(result.content[0].text).not.toContain("D1 internal detail");
});

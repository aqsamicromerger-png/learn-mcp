import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Both tools only return information: they change nothing and call no outside service.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

// Builds a fresh server for every request. One Worker copy answers many users at
// once, and their requests would collide if they shared a server.
function createServer(): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

	// The model reads the descriptions below to choose a tool, so they say what the
	// tool does, what it returns and when to use it.
	server.registerTool(
		"greet",
		{
			title: "Greet a person",
			description:
				"Returns a short, friendly greeting for one person. Use it when the user asks to greet, welcome or say hello to someone by name.",
			inputSchema: z.object({
				name: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.describe("Name of the person to greet, for example Ayesha."),
			}),
			outputSchema: z.object({
				greeting: z.string().describe("The greeting, ready to show to the user."),
			}),
			annotations: READ_ONLY,
		},
		({ name }) => {
			const greeting = `Hello, ${name}! Nice to meet you.`;
			return {
				content: [{ type: "text", text: greeting }],
				structuredContent: { greeting },
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Returns the current date and time in one timezone. Use it when the user asks what time or date it is now, in general or in a place. For a city, pass its IANA timezone: for example, Lahore is Asia/Karachi.",
			inputSchema: z.object({
				timezone: z
					.string()
					.trim()
					.max(64)
					.default("UTC")
					.describe("IANA timezone name, such as Asia/Karachi or Europe/London. Defaults to UTC."),
			}),
			outputSchema: z.object({
				timezone: z.string().describe("The timezone used for local_time."),
				utc_time: z.string().describe("The current moment in UTC, in ISO 8601 format."),
				local_time: z.string().describe("The same moment in the timezone, written for people."),
			}),
			annotations: READ_ONLY,
		},
		({ timezone }) => {
			const now = new Date();

			let local_time: string;
			try {
				local_time = new Intl.DateTimeFormat("en-US", {
					dateStyle: "full",
					timeStyle: "long",
					timeZone: timezone,
				}).format(now);
			} catch {
				// Intl throws on a timezone it doesn't know. We return a clear error
				// instead, so the model can correct the name and try again.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Unknown timezone "${timezone}". Use an IANA name such as Asia/Karachi, or leave timezone out for UTC.`,
						},
					],
				};
			}

			return {
				content: [{ type: "text", text: `The time in ${timezone} is ${local_time}.` }],
				structuredContent: { timezone, utc_time: now.toISOString(), local_time },
			};
		},
	);

	return server;
}

// Created once, when the Worker starts. That is safe because the handler holds no
// request data: it only knows how to call createServer.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
	fetch(request, env, ctx): Promise<Response> {
		return handleMcp(request, env, ctx);
	},
} satisfies ExportedHandler;

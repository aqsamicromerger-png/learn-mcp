# Step 01 notes: Hello World, a minimal remote MCP server on Cloudflare

Live server: https://learn-mcp-step-01.aqsa-mcp-27.workers.dev/mcp

Route: FDE Hackathon

Hours: in class 4 · at home 0 · total 4

## What I built and how to run it

A small remote MCP server on Cloudflare Workers, with no sign-in. It has two tools:

- `greet` takes a `name` and returns a friendly greeting.
- `get_time` takes an optional IANA `timezone`, such as `Asia/Karachi`, and returns the current time. Without one, it uses UTC.

The server code is in `src/index.ts`. It needs Node 24. Run every command inside `step-01-hello-world/`.

**Run it on your computer**

```powershell
npm.cmd install
npm.cmd run dev
```

The server is then at `http://localhost:5173/mcp`. Press Ctrl+C to stop it.

**Test it**

```powershell
npm.cmd run typecheck
npm.cmd test -- --run
npm.cmd run check
```

- `typecheck` checks the TypeScript types.
- `test` runs 8 tests, including one that sends 20 requests at the same time.
- `check` looks at formatting, lint and types. If it says "memory allocation failed", close some programs and try again.

**Try the tools in the MCP Inspector**

Keep `npm run dev` running and use a second PowerShell window:

```powershell
npx.cmd -y '@modelcontextprotocol/inspector@2.21.0' --server-url http://localhost:5173/mcp --transport http --protocol-era modern
```

In the browser, turn on the switch beside `localhost:5173`, open **Tools**, choose a tool, fill in its field and select **Execute Tool**. The Inspector's link holds a private token, so don't share it.

**Deploy it**

```powershell
npx.cmd cf auth login
npm.cmd run deploy
```

The first command opens Cloudflare in the browser to approve the sign-in. The second puts the server online for anyone who has the link.

## My decisions

- workers.dev name: `aqsa-mcp-27`
- Reason: I chose this name according to my project and personal identity.

## Practice

Practice: not done yet

## Reflection

- What I learned: Maine seekha ke MCP ke zariye AI applications external tools aur services ke saath connect ho kar real-world tasks perform kar sakti hain.
- What was hard, and how I got past it: Step 01 mein mere liye sab se mushkil Cloudflare authentication aur Node.js setup tha. Node computer restart karne se chala, aur sign-in `npx.cmd` istemal karne se hua.
- What I will learn next on my own: Main khud se aage MCP servers banana, AI agents ko tools se connect karna aur real-world tasks automate karna seekhna chahti hoon.

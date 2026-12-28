# Step 02 notes: Designing good tools

Live server: https://learn-mcp-step-02.aqsa-mcp-27.workers.dev/mcp

Route: FDE Hackathon

Hours: in class 2 · at home 0 · total 2

## What I built and how to run it

A small notebook for a sales rep's customer notes, as a remote MCP server on Cloudflare Workers. It has four tools:

- `list_notes` shows each note's ID, title, category and date, one page at a time.
- `get_note` returns one note in full.
- `create_note` saves a note with a title, a body and a category: `call`, `meeting`, `follow_up` or `other`.
- `delete_note` deletes one note for good.

The tools are in `src/notes.ts`. The notes are stored in Workers KV, not in the Worker's memory, because Cloudflare runs many copies of the Worker and each has its own memory. A new note can take up to a minute to show in `list_notes`.

There is no sign-in until step 4, so anyone with the link can read and delete notes. It holds made-up notes only.

It needs Node 24. Run every command inside `step-02-tool-design/`.

**Run and test it on your computer** (with simulated KV storage)

```powershell
npm.cmd install
npm.cmd run dev
npm.cmd run typecheck
npm.cmd test -- --run
```

The server is at `http://localhost:5173/mcp` while `dev` runs. `test` runs 24 tests. Some make the storage fail on purpose, so "Could not..." lines in the output are expected.

**Deploy it**

```powershell
npx.cmd cf auth login
npx.cmd cf kv namespaces create --title learn-mcp-step-02-notes
npx.cmd cf deploy
```

The namespace is created only once. Its ID goes into `cloudflare.config.ts` before the first deploy.

## A bad tool and a good one

`src/bad-notes.ts` holds a tool that is bad on purpose, and the server never uses it. [COMPARISON.md](COMPARISON.md) explains why the good version gets called correctly more often.

## Did the model pick the right tool?

Five prompts, worded the way a user would, without naming a tool. In both apps, the first message also pointed to the server:

| Prompt | Expected tool | Claude | ChatGPT |
| --- | --- | --- | --- |
| I just called Ali at Karachi Foods. He wants a price list on Friday. Please save that. | `create_note` | Yes | Yes |
| We met Sana from Lahore Traders today and agreed on 5% off orders above 100 boxes. Write that down. | `create_note` | Yes | Yes |
| Which customer notes do I have so far? | `list_notes` | Yes | Yes |
| What exactly did I write about Sana? | `get_note` | Yes | Yes |
| I don't need the note about Ali any more. Get rid of it. | `delete_note` | Yes | Yes |

- **Claude needed a hint for the first prompt.** In the first two runs, with no hint, it saved prompts 1 and 2 to its own memory instead of calling `create_note`. We don't know if the connector was on in those chats. The table shows the third run, where the first message also mentioned the connector. So this test does not prove that Claude picks `create_note` over its own memory without a hint.
- **ChatGPT had a hint too:** the first message picked `learn-mcp-step-02` with `@`. Its screenshots don't show tool names, but the live server confirms the result: ChatGPT's note about Sana is stored, and the notes about Ali are gone.
- **Claude asked before deleting.** It asked for permission before it ran `delete_note`, which has `destructiveHint: true`.
- **Both apps share one notebook.** ChatGPT found the note that Claude had saved and pointed out the duplicate.

## My decisions

- Maine MCP tools ke names aur descriptions ko simple aur meaningful rakhne ka faisla kiya, taake AI agents unka purpose asaani se samajh saken aur sahi tool select kar saken.

## Practice

Practice: not done yet

## Reflection

- What I learned: Maine seekha ke MCP tools ke clear names, descriptions aur meaningful error messages AI agents ko tools samajhne aur unhein sahi tareeqe se use karne mein madad dete hain.
- What was hard, and how I got past it: Step 02 mein mere liye sab se mushkil MCP tools ke names, descriptions aur error handling ko sahi tarah configure karna tha, jise maine Claude ki guidance aur testing ke zariye solve kiya.
- What I will learn next on my own: Main khud se aage AI agents ki memory, context management aur tool selection ko behtar banana seekhna chahti hoon, taake agents zyada intelligent aur reliable tareeqe se kaam kar saken.

# Step 03 notes: Resources and Prompts

Live server: https://learn-mcp-step-03.aqsa-mcp-27.workers.dev/mcp

Route: FDE Hackathon

Hours: total about 1

## What I built and how to run it

1. Resource se user saved note ka poora text dekh sakta hai.
2. `summarize_notes` prompt se user saved notes ki summary bana sakta hai.

To run it in PowerShell, inside this folder:

```powershell
npm.cmd install
npm.cmd run dev
npm.cmd test
npx.cmd cf deploy
```

## My decisions

Main ne `summarize_notes` mein `since` date shamil ki, kyun ke user sirf ek khaas tareekh ke baad save kiye gaye notes ki summary dekh sakta hai.

## Why MCP prompts are rarely used today, and how a skill differs

Prompts are still in the MCP spec and are not deprecated, but few servers use them. A person has to know the prompt exists, find it in the client's menu and fill in its arguments. The model doesn't pick it by itself when a task calls for it. Clients also show prompts in different ways, and a client may not show them at all, so a server can't count on them. Most people just type what they want.

A skill served over MCP (step 10) is a folder of instructions, a `SKILL.md` with optional extra files, that teaches the model how to do a job with the server's tools.

|                           | Prompt (`summarize_notes`)                               | Skill over MCP                                                                                                                       |
| ------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Who picks it**          | The user, for example from a slash menu                  | Usually the model, from the skill's name and description. The user can pick it too                                                   |
| **When it loads**         | When the user runs it: the whole message enters the chat | The name and description come first. The full instructions load only when a task needs them, and extra files only when they are read |
| **What it holds**         | Message text with a few arguments                        | A full procedure, with supporting files                                                                                              |
| **What the user must do** | Know about it and run it                                 | Ask in normal words, and approve the skill if the client asks                                                                        |

**Why a skill works better across clients.** It doesn't depend on each client having a prompt menu, because the model can find the skill from its description. The user asks in normal words in any client that supports skills. The skill's files are read as ordinary MCP resources, in the open Agent Skills format, so one skill on the server serves all of those clients.

Skills over MCP is still new, so support has limits too. Step 10's README says that it is in beta in Claude and that ChatGPT has partial support. A client without it can still use the tools, so tool descriptions must make sense without the skill.

**What this means for `summarize_notes`.** It stays as one small prompt, for a manager who wants a ready-made summary. If the procedure grows, it should become a skill.

## Tool, resource or prompt?

The question to ask for each feature is: who should decide when it is used? The model picks tools, the app or the user picks resources, and the user picks prompts.

| Feature                   | It is a              | Why                                                                                                                                                                    |
| ------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_note`             | Tool                 | It changes data. Resources are read-only and a prompt only writes a message, so a tool is the only fit. The model fills in the title, text and category from the chat. |
| `delete_note`             | Tool                 | It changes data and can't be undone. `destructiveHint` tells the client this, so it can ask the user first.                                                            |
| `list_notes`              | Tool                 | The model needs it in the middle of a task, to find the ID of a note the user describes. It has inputs (`limit`, `cursor`) that the model chooses.                     |
| `get_note`                | Tool                 | The model reads a note when the question needs it, without the user attaching anything.                                                                                |
| `note://{id}`             | Resource (template)  | A rep wants to attach one account's note to a chat on purpose. It is read-only data with a fixed address.                                                              |
| `resources/list`          | Part of the resource | The app needs it to show the user which notes can be attached. The model doesn't call it.                                                                              |
| List-changed notification | None of the three    | It is a message from the server that says "fetch the resource list again". It carries no data.                                                                         |
| `summarize_notes`         | Prompt               | A manager starts it on purpose and gets the same well-worded request each time. It reads nothing itself: the model does that with the tools.                           |

**The same note can be read in two ways, and that is on purpose.** `get_note` is for the model and `note://{id}` is for the user. Both use the same `readNote` function, so they can't disagree. Some clients don't show resources, and there the tool still works.

### Should anything move?

Nothing has to move now. These are suggestions, and no code was changed for them:

1. **`summarize_notes` should become a skill in step 10.** Its message is already a four-step procedure, and that is a skill's job. As a skill, the model could also pick it when a manager just asks for a summary.
2. **Keep `get_note` and `list_notes` as tools.** They only read data, so they look like resources, but then the model could no longer find a note by itself, and clients without resources would lose the notes.

### Added after the review: a `since` date

Managers asked for the week's notes, but `summarize_notes` had no date. It now takes an optional `since` date (`YYYY-MM-DD`, in UTC) and tells the model to keep only notes saved on or after it. `list_notes` can't filter by date, so the model still goes through every page. The database in step 5 makes that filter easy.

## What the live check showed

Checked on 2026-12-28 with direct MCP requests to the live server: the note template, the resource list, reading a note by its URI, the "not found" error and the `summarize_notes` prompt all work.

The list-changed notification arrived in local tests, but not in the one live test. That fits how it works: `notify` reaches only the streams open in the same running copy of the Worker, and Cloudflare can send the two requests to different copies. No note was lost, because the app can always fetch the list again.

## What each client shows

Checked on 2026-12-28 with my own accounts.

- **claude.ai, tools:** `create_note` worked, and Claude read the note back when I asked.
- **claude.ai, resources:** Claude itself asked for permission to list this connector's resources, then listed them (`claude-resources.png`). I found no option to attach a note myself: the **+** menu, under **Plugins** and **Connectors**, showed only on/off switches and **Tool access**.
- **claude.ai, prompts:** I found no option to pick `summarize_notes`. I pasted the prompt's text into a chat instead, and Claude summarized both notes (`claude.png`).
- **Claude Desktop:** not checked.
- **ChatGPT, tools:** it found both notes with their dates and summarized them (`chatgpt.png`).
- **ChatGPT, resources and prompts:** the part of the **@** menu I looked at listed each connector as a whole. I saw no single note and no `summarize_notes` there.
- **MCP Inspector 2.21.0:** against the live server, the **Resources** tab listed two notes and opened one (`inspector-resources.png`). The **Prompts** tab ran `summarize_notes` with `since` set to 2026-12-21 and returned the full text with that date filled in (`inspector-prompt.png`).

## Fixed after the Claude test: the date in `list_notes`

`summarize_notes` tells Claude to filter by the date in `list_notes`, but Claude said the list showed no dates. The tool sent `created_at` only in the structured content, not in the text. Now each line of the text has the date too, so a client that shows the model only the text can filter without opening every note. After the redeploy I sent the same prompt again, and Claude said the filter now works straight from the list.

## Practice

Practice: not done yet

## Reflection

- What I learned: Main ne seekha ke tool user ke kehne par action leta hai, resource saved data dikhata hai aur prompt user ko tayyar instructions deta hai. Claude, ChatGPT aur Inspector har ek ka apna alag role hota hai.
- What was hard, and how I got past it: Step 03 mein Tool, Resource aur Prompt ka farq samajhna mushkil laga, lekin Inspector mein teeno ko practically test karke samajh liya.
- What I will learn next on my own: Main Step 04 mein Authentication (Auth) seekhna chahti hoon, taake har user sign-in kar sake aur sirf apne saved notes dekh sake.

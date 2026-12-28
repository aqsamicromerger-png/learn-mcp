# A bad tool and a good one

Both tools save an account note. `create_note` is in [src/notes.ts](src/notes.ts). `process` is in [src/bad-notes.ts](src/bad-notes.ts): it is bad on purpose, and the server never registers it.

## What the model sees

The model never sees our code. This is all it gets for the bad tool:

```json
{
	"name": "process",
	"inputSchema": { "type": "object", "properties": { "data": {} }, "required": ["data"] }
}
```

|             | Bad: `process`         | Good: `create_note`                                     | Why it matters                                                                        |
| ----------- | ---------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Name        | Could mean anything    | Says what it does                                       | Some apps search tools by the user's words, and "save a note" never matches "process" |
| Description | None                   | What it does, when to use it, what it can't do          | The model picks a tool from this text                                                 |
| Input       | `data` can be anything | `title`, `body` and one of four categories, with limits | The model knows what to send, and mistakes are refused                                |
| Annotations | None                   | Writes, but deletes nothing                             | The app can decide when to ask the user first                                         |
| Result      | `ok`                   | The new note's ID, title, category and date             | The model can use the ID to read or delete the note                                   |

## What happened when we called them

We sent both tools the same three inputs, with simulated KV storage.

| Input                                       | `process` | `create_note`                                        |
| ------------------------------------------- | --------- | ---------------------------------------------------- |
| Title, body and category `call`             | `ok`      | Saved, and returned the ID                           |
| Category `email`, which doesn't exist       | `ok`      | Refused, and named the four allowed categories       |
| Only `{ "note": "Ali wants a price list" }` | `ok`      | Refused, and named the three missing or wrong fields |

`process` said `ok` every time, but `list_notes` could not show any of its notes, because they were not stored in the shape it expects. The user would be told that the note was saved, and then never find it.

## Why the good version gets called correctly more often

1. **It is easier to choose.** Its name and description use the words a sales rep would use.
2. **It is easier to fill in.** The schema shows every field, its limits and the allowed categories.
3. **It is easier to correct.** A wrong call gets an error that says what to fix, so the model can try again. `ok` hides the mistake.

We tested how the tools behave, not how often a model picks them. That test comes after the deploy, with real prompts in Claude and ChatGPT.

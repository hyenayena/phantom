# phantom

Phantom comments: notes a model leaves on lines of project code. They are shown to the model in the text it reads, each on a row of its own like an ordinary comment, and they are never in the file.

```
41  async function refresh() {
      // 👻 k3 (line 42): lock first, or two chats overwrite the token
42    await lock();
```

`grep`, `cat`, git, tests and people see the file without them. Line numbers stay those of the file; a row has none of its own and names the line it is about.

## Commands

| Command | Agent policy | What it does |
|---|---|---|
| `phantom list [<project\|file>]` | safe | The notes, with their files and lines |
| `phantom show <id>` | safe | One note in full |
| `phantom add <file>:<line> <text>` | safe | Leaves a note over a line |
| `phantom edit <id> <text>` | safe | Changes the text of a note |
| `phantom rm <id>` | confirm | Deletes a note |

An assistant sees notes only of files the rules files let it read, and changes notes only in projects isolated for the work session.

## How it works

- **Writing.** The model writes `// 👻 text` (with the comment sign of the language) in an ordinary edit. The chat provider takes the row out before the file is written and saves the note for the next line of code. A note left out of a later edit stays; only `phantom rm` deletes one.
- **Place.** A note holds on to the text of its line and its neighbours, not to a number. When the file changed, it is compared with the versions the note knows (up to 12) and the note moves with its line; else the same line with the same neighbours is looked for, and only a single match counts. A renamed file is found by git or by its content. A note with no sure place is not shown beside code: the top of the file says how many lost theirs. A note over changed code says `code changed since`.
- **Storage.** `<YENA_DATA>/phantom/notes/<project>.json`, outside the repository, written atomically with mode 0600. Worktrees and stages of a project share its notes. Lines are kept as hashes, note texts as they are. Logs carry metadata only.
- **Limits.** A row shows up to 160 characters, a note holds up to 2000.

## For chat providers

`src/public.ts`: `phantomNotes(moduleDataDir, log)` gives `view` (put notes into text that was read), `take` (take them out of text about to be written) and `place` (save them once it was written); `phantomHint(names)` is what the model is told, with the names of its tools (`PHANTOM_HINT`: those of Claude Code). A provider must apply its rules before calling them. `claude` and `grok` use it; `gemini` does not yet.

## Development

Inside the host tree, from `modules/phantom`: `npm run typecheck && npm test`.

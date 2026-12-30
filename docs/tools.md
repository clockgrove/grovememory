# The tools

## Permissions

`what_holds` (including briefs), `what_changed`, `search_memory` and `statement_history` use the caller's session and the history its copies share. A caller without a known session gets no private grant. A one-off approval is only for its original occasion. Search shows the scoped decisions from a permission message in place of the raw message.

An explicit grant to everyone or an owner tap can share a standing permission. Read the exact words and subject together. It covers nothing else. For money, deletion, publishing or releasing, keys or access, another session gets an ask-first notice even if the owner selected all sessions. Memory never answers any agent’s permission prompt.

## Connected sessions

Install the [hook](hook.md). Claude Code, Codex and GitHub Copilot CLI supply the session id. Put `grovememory` on the session shell's PATH. With the default folders the shell needs no GroveMemory variables. When moving settings, set the same `GROVEMEMORY_CONFIG_DIR` for the hook and connect. The printed commands carry that setting. Both the hook and `grovememory connect on` print commands such as `grovememory session what_holds`.

- **Server** - [`grovememory deploy`](deploy.md) writes the HTTPS origin to `server` in the settings folder. HTTP works on loopback for development. The command reads `session-key` there, with owner-only permissions (`chmod 600` on Unix). Keep the feeder's write key out of the session.
- **Computer** - Without a server address, the command reads `record-dir` and, for search, `index-dir` in the same folder. Without these files the installed command uses its default record and index. To select other locations, put the full path of the existing record and the separate index in these files, one path per file without quotes. Saving a note locally needs the feeder's [model settings](settings.md) to redact names.

For a single call, `GROVEMEMORY_SERVER`, `GROVEMEMORY_DIR` and `GROVEMEMORY_INDEX_DIR` override their respective files. An empty server variable selects the computer. The feeder only uses its own server variable.

Skip any user or project MCP registration. Remove any existing GroveMemory registration from those settings first, since it gives tools independently of the hook. Between connecting and disconnecting, use the commands printed by the first line.

```sh
grovememory connect on
grovememory connect off
```

Give the tool name and optionally one JSON object with its arguments. For another page pass the complete `next` object. For a local brief this includes `briefId`. A new process reads the kept lines without asking a model. If they no longer give the same brief, start again at page one. Local calls allow up to an hour for work such as the first search. Tool refusals go to standard error and the command exits with failure. The command fills in the current session for a note. Each call uses the existing MCP server once. Without a connected `CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`, commands fail and `grovememory session what_holds` explains how to connect on standard error. When a connected session's [switch](page.md#settings) is off on the computer or the global `off` file exists, calls fail silently. Disconnect cannot withdraw text already read. This separates sessions of one trusted owner. Anyone with the same account can still run `grovememory connect on` or access the owner's files.

## Direct MCP access

`GROVEMEMORY_DIR=<folder> GROVEMEMORY_CONFIG_DIR=<folder> grovememory stdio` serves them to one agent over stdio. Each call checks the global `off` file, even without a session id, and the session switch when there is one. While off it returns only the off notice and records nothing. Set `GROVEMEMORY_INDEX_DIR` too for `search_memory`, which opens the index when it is first called, `GROVEMEMORY_BRIEF_DIR` for briefs, and `GROVEMEMORY_PROJECT` for the project whose view a session gets. `createServer({ record })` in `src/mcp.ts` gives the same server for any other transport. The same options object can supply `timeZone`, `search`, `arbiter`, `briefs`, `own`, `usage`, `session`, `isOn` and `savedProject`.

| Tool | What it answers |
| --- | --- |
| `what_holds` | Every decision that holds, now or `at` a past time; a brief; or the leanings, stale, unsure or one-time orders |
| `what_changed` | What holds differently `since` the cursor of an earlier answer |
| `statement_history` | One decision with everything it did and that was done to it, the exact words, and who checked what |
| `search_memory` | Decisions, messages and sessions' notes on a subject; it can miss |
| `add_note` | Saves a session's own note, `inferred` or `relayed` |

- `what_holds` is what a session reads when it starts, so it is short: one line for each decision, under a heading for what it is about. The line has the id, the day of the person's last word, its mark if any, and the sentence. When another decision is the reason to ask first, the `ASK FIRST` line adds that decision’s sentence in parentheses after `what changed:`. Timed decisions show the local deadline with its zone here and in `search_memory`. A renewed hold without a new limit at or after expiry and work marked DUE omit the old deadline. AIDR history uses the same zone for both timestamps. Stdio uses `GROVEMEMORY_TIME_ZONE` or the computer’s zone. Remote tools use the latest recent summary’s zone or UTC. Event conditions stay in words. The marks are `ASK FIRST`, `IN PLACE` and `DUE`, which comes with what GitHub shows of the event and its link, or says that it is in the session's words.
- It counts what it leaves out: leanings, stale and unsure decisions, and orders for one occasion. `show` gives each of those lists.
- `what_holds`, `what_changed` and `search_memory` take a `project`. They then leave out what is only about other projects, and say how many that was and which projects. A decision about something unknown is included and counted.
- With `GROVEMEMORY_PROJECT`, a call that names no project gets the view of that one. It can still name another, or `*` for every project. Each answer says whose view it is. It is a view and never a wall: `statement_history` crosses projects.
- Ids are short: the beginning of the id, long enough that no other in the record begins so and a little more, and where the decisions of one message differ only at the end, the end after `..`. `statement_history` takes a whole id, a short one, or any beginning that only one has. Given one that several have, it names them and does not pick.
- Every tool answers with text alone. Claude Code hands its model the structured result of a tool and not its text when there are both. The lines above the entries have what a session needs to go on: whose view it is, how many entries there are, what was left out and why, the next page as the arguments to call with, and the cursor.
- For a replacement or repeat, `NOW` comes first if the chain leads to a decision that holds. A decision that ended another appears under `by`, without a `NOW` line. A repeat keeps the earlier decision under `by` and names the decision that ended it under `ended by`.
- `search_memory` gives a message with what was read from it. In messages and decision quotes, `[pasted]` marks lines copied from elsewhere and `[picked]` marks labels selected in a dialog. One whose decisions are all found themselves is left out. A message read only as orders for one occasion appears if it ranks first, marked `FOR THAT ONE TIME`. The tool keeps looking until it has 20 regular matches or the index has no more, before grouping messages with decisions. A winning one-time message takes an extra place. Weaker ones are omitted and the orders left out are counted. Give `once: true` to include those orders too.
- One answer has up to 30,000 characters of entries, and the rest is on the next page. An entry that is longer than that is cut there and says so. `add_note` refuses a note that would be, counted with its session, model and project, and says how long it is and how long it may be.
- A cursor names what the record held at one moment, with the clock, which decides what is stale. Page 2 onward is read at page 1's cursor, so a growing record moves nothing between pages. An item can be stored after one received later. The count shows it, and the cursor is refused, so the agent reads `what_holds` again instead of missing a change.

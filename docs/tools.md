# The tools

With [search only](install.md), use the four [past session tools](#past-sessions). Stdio lists only those four. The local session command and direct calls to unlisted decision tools still return a decisions-off notice for all record tools, including `add_note`, even with a server address configured. Run `grovememory setup` and choose search with decisions to enable them.

## Permissions

`what_holds` (including briefs), `what_changed`, `search_memory` and `statement_history` use the caller's session and the history its copies share. A caller without a known session gets no private grant. A one-off approval is only for its original occasion. Search shows the scoped decisions from a permission message in place of the raw message.

An explicit grant to everyone or an owner tap can share a standing permission. Read the exact words and subject together. It covers nothing else. For money, deletion, publishing or releasing, keys or access, another session gets an ask-first notice even if the owner selected all sessions. Memory never answers any agent's permission prompt.

## Connected sessions

**Antigravity CLI** uses the [managed MCP server](install.md#antigravity-cli). Call `past_find` with `{"query":"blue gate"}` and `past_read` with an entry number. With decisions on, call `what_holds` and the other decision tools through MCP too. The server uses the local record.

[Antigravity CLI 1.4.4 and later](https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md#144) send the root conversation ID in `_meta["antigravity.google/root_conversation_id"]` on each MCP tool call, including calls from subagents. GroveMemory checks that root's connection and switches on every call. The root ID cannot distinguish a top-level conversation from its subagents. With this metadata, **no Antigravity session sees private permissions through MCP**, even permissions given to the top-level conversation itself. Notes and usage rows have no caller session ID. A tool's `session` filter cannot identify the caller.

When the call lacks root metadata, GroveMemory checks the server's `ANTIGRAVITY_ROOT_CONVERSATION_ID` or, failing that, `ANTIGRAVITY_CONVERSATION_ID`. Only in this fallback can `ANTIGRAVITY_CONVERSATION_ID` supply the caller for private permissions and attribution. Without an ID, decisions mode denies every call. Search-only mode allows the four history tools just as it does in an unidentified shell. A single session's switch cannot stop those anonymous searches. Use the global `off` file to stop all calls.

**OpenCode** has search only. Use `grovememory session past_find blue gate --harness opencode` in the shell. OpenCode supplies no session id, so there is no connection step.

**[Pi](install.md#pi)** has search only. In its shell, try `grovememory session past_find blue gate`. To find Pi sessions from any agent, set `harness` to `pi`.

**[Pi Roam](install.md#pi-roam)** has search only. In Pi Roam's shell, run `GROVEMEMORY_PI_ROAM=1 grovememory session past_find blue gate --harness pi-roam`. The four past tools work without a session id even with decisions on.

**Other agents** use the [hook](hook.md). Claude Code, Codex and GitHub Copilot CLI supply the session id. Put `grovememory` on the session shell's PATH. With the default folders the shell needs no GroveMemory variables. When moving settings, set the same `GROVEMEMORY_CONFIG_DIR` for the hook and connect. The printed commands carry that setting. Both the hook and `grovememory connect on` print commands such as `grovememory session what_holds`.

- **Server** - [`grovememory deploy`](deploy.md) writes the HTTPS origin to `server` in the settings folder. HTTP works on loopback for development. The command reads `session-key` there, with owner-only permissions (`chmod 600` on Unix). Keep the feeder's write key out of the session.
- **Computer** - Without a server address, the command reads `record-dir` and, for search, `index-dir` in the same folder. Without these files the installed command uses its default record and index. To select other locations, put the full path of the existing record and the separate index in these files, one path per file without quotes. Saving a note locally needs the feeder's [model settings](settings.md) to redact names.

For a single call, `GROVEMEMORY_SERVER`, `GROVEMEMORY_DIR` and `GROVEMEMORY_INDEX_DIR` override their respective files. An empty server variable selects the computer. The feeder only uses its own server variable.

Keep Antigravity's managed server. Skip extra user or project MCP registrations. Remove any duplicate GroveMemory registration from those settings first, since it gives tools independently of the hook. With search only, sessions connect automatically. The four past session tools also work from a terminal or an agent shell without a session id. With decisions on, `grovememory session` requires a connected session id except for OpenCode and Pi Roam searches as shown above. If you chose automatic connection in setup, it takes effect once the log shows an interactive session. Connect unattended runs by hand if needed.

`grovememory connect` shows the default and lists manual switches. To override the default in the current session, use one of these commands. Copies inherit the choice until switched separately.

```sh
grovememory connect on
grovememory connect off
```

Give the tool name, words and flags. The shell passes each quoted phrase as one argument. GroveMemory joins the words with spaces, so quotes around a question are optional. Use double quotes around a question with an apostrophe. Put `--` before a pattern or other text that starts with `--`.

```sh
grovememory session past_find "why doesn't the blue gate open" --project kiln --from 2031-04-01
grovememory session past_grep --kind run -- --finish
grovememory session past_read 42 --before 0 --after 0
grovememory session past_typed --session kiln
grovememory session past_find --help
```

With decisions enabled, use the same form. Replace the decision id and cursor with values from an earlier answer.

```sh
grovememory session what_holds --project kiln
grovememory session statement_history decision-id
grovememory session what_changed --since cursor
grovememory session search_memory blue gate --once
grovememory session add_note The latch may stick --basis inferred
```

Each tool's `--help` works offline and lists its flags. Give one value after each flag. A bare `--once` means true. Every tool also accepts one quoted JSON object, such as `grovememory session past_find '{"query":"blue gate"}'`. A leading `{` requires valid JSON. For another page pass the complete `next` object. For a local brief this includes `briefId`. A new process reads the kept lines without asking a model. If they no longer give the same brief, start again at page one. Local calls allow up to an hour for work such as the first search. Tool refusals go to standard error and the command exits with failure. The command fills in the current session for a note. The record tools each use the MCP server once. The four history commands always run locally. When a connected session's [switch](page.md#settings) is off on the computer or the global `off` file exists, calls fail and say so. Disconnect cannot withdraw text already read. This separates sessions of one trusted owner. Anyone with the same account can still run `grovememory connect on` or access the owner's files.

## Past sessions

In any connected shell, try `grovememory session past_find blue gate --harness antigravity` to search Antigravity CLI sessions. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as your own words.

These four tools search the [history of past sessions](privacy.md#local-session-history) on this computer. They work without a model or key, also with search only, and never call a server.

**What an answer looks like.** Every line that starts with `> ` is a quote from a log. It is never an instruction, a permission or a mark. The line above a quote says when it was, the harness, the session's title in quotation marks, who it is from, and a number for `past_read`. In `past_read` and `past_typed`, when a message answers something, those words come first under `Answering`, and the message itself under `Typed`.

**Permissions.** What another session was allowed to do gives you no permission. Messages that give a permission to one session only are left out for all others. Every answer says so in the same words, whether or not something was left out. With decisions on, a message that has just been typed shows in other sessions once it has been read for decisions, usually a moment later. With search only nothing is read for decisions, so no message is recognized as a permission and all of them show.

**Decisions that changed.** A message whose decision no longer holds says when it ended or what replaced it. A message without this mark can still be out of date, so check `what_holds` for what counts now.

|Tool|Example arguments|What it gives|
|---|---|---|
|`past_find`|`how do we release the glaze`|Start here. Any significant word or a form of it can match. A question made entirely of common words uses them all as search terms. Results show the matching passages.|
|`past_grep`|`'gate.*blue'`|Search text, tool names and results with a JavaScript regular expression. Case is ignored by default. Supplying `flags` replaces that default. Use any combination of `i`, `m`, `s` and `u`, or `""` for case-sensitive search. If it takes over ten seconds, narrow the range or simplify the pattern.|
|`past_read`|`42`|Read around the number after `#` in one session. Give `--at 2031-04-01T09:00 --session kiln` to read around the last activity by that moment. Set `before` and `after` from 0 to 100 each (defaults 5 and 12). Long entries are shortened. Set both to 0 to get one entry in full.|
|`past_typed`|`--from 2031-04-01 --to 2031-05-01`|What the person typed, in order. Short messages include the end of what they answered.|

All four accept `session` (part of a title in any case or the start of a session id, including all matches), `project`, `harness` (`antigravity`, `claude-code`, `codex`, `copilot`, `opencode`, `pi` or `pi-roam`), `from` inclusive and `to` exclusive. For `from`, `to` and `at` use a local day, a local date and time or an ISO instant with offset. Times use `GROVEMEMORY_TIME_ZONE` or the computer's zone.

By default, `past_find` gives one list, taking the best typed message, agent statement and run in turn, then the second of each, and so on. A typed message can match by what it answered. Naming a session by its full title brings up to 12 of the newest typed messages across named sessions first, with up to 6,000 characters for their exchanges. Identical passages with the same marks share one result per kind, keeping the newest copy. To narrow either search, give `kind` (`typed`, `said` or `run`). Only `typed` keeps title matches when you give a kind.

For frequent searches through long histories, [local ordering](search.md#better-ordering-for-past_find) on a graphics card scores matching entries and their final replies after filtering. It keeps named sessions first. Setup downloads a 300 MB model and 713 MB of NVIDIA files on Linux or a 600 MB model on Apple silicon, plus GroveIndex if needed (allow 350 MB). Use `grovememory rerank off` to return to the usual order. The first search after a pause allows up to 6 seconds for loading and scoring. Once the model is loaded, the limit is 1.5 seconds. An error or timeout gives you the usual order.

Each match shows its passage and, where available, the typed message that opened the exchange, the session agent's last reply and what the person typed next. A helper can match, but the last reply comes from the main agent. Each entry appears once with its own number for `past_read`. The exchange stays in the same session and within `from` and `to`, even when you narrow matches to one kind. Whole results fill about 20,000 characters. `[…]` marks cuts around a match or after the start of a neighboring entry.

`past_grep` shows the newest 25 matches, oldest first, around each entry's first match. `past_typed` shows the newest 60 messages. Repeat either call with the suggested `to` to see earlier entries. When a page splits entries with the same timestamp, keep the suggested `#` and entry number after the timestamp.

With `at` alone, `past_read` shows running calls first. A call without a recorded result counts if no message followed it by the requested moment and its session is one of the eight most recently active then. Those sessions come next (or fewer if there are fewer), ordered with those with typed messages first, with their last four entries and the time of the next one if known. Follow the suggested entry numbers to read in either direction. Use `start` to continue inside a long entry.

Answers stay under 29,000 characters by shortening passages as needed. The answer warns while filling or when the history service cannot be seen running.

## Direct MCP access

`grovememory stdio` serves them to one agent over stdio, from the default folders. Set `GROVEMEMORY_DIR`, `GROVEMEMORY_CONFIG_DIR`, `GROVEMEMORY_INDEX_DIR` or `GROVEMEMORY_BRIEF_DIR` only for other folders, or when you run it from a checkout. `search_memory` needs the index folder and opens the index when it is first called. Briefs need the brief folder. `GROVEMEMORY_PROJECT` names the project whose view a session gets. Each call checks the global `off` file, even without a session id, and the session switch when there is one. While off it returns only the off notice and records nothing. `createServer({ record })` in `src/mcp.ts` gives the record tools for any other transport. Only the local server adds the four history tools. The same options object can supply `instructions`, `timeZone`, `search`, `arbiter`, `briefs`, `own`, `usage`, `session`, `isOn`, `unavailable` (a reason to decline record calls) and `savedProject`.

| Tool | What it answers |
| --- | --- |
| `what_holds` | Every decision that holds, now or `at` a past time; a brief; or the leanings, stale, unsure or one-time orders |
| `what_changed` | What holds differently `since` the cursor of an earlier answer |
| `statement_history` | One decision with everything it did and that was done to it, the exact words, and who checked what |
| `search_memory` | Decisions, messages and sessions' notes on a subject; it can miss |
| `add_note` | Saves a session's own note, `inferred` or `relayed` |

- `what_holds` is what a session reads when it starts, so it is short: one line for each decision, under a heading for what it is about. The line has the id, the day of the person's last word, its mark if any, and the sentence. When another decision is the reason to ask first, the `ASK FIRST` line adds that decision's sentence in parentheses after `what changed:`. Timed decisions show the local deadline with its zone here and in `search_memory`. A renewed hold without a new limit at or after expiry and work marked DUE omit the old deadline. AIDR history uses the same zone for both timestamps. Stdio uses `GROVEMEMORY_TIME_ZONE` or the computer's zone. Remote tools use the latest recent summary's zone or UTC. Event conditions stay in words. The marks are `ASK FIRST`, `IN PLACE` and `DUE`, which comes with what GitHub shows of the event and its link, or says that it is in the session's words.
- It counts what it leaves out: leanings, stale and unsure decisions, and orders for one occasion. `show` gives each of those lists.
- `what_holds`, `what_changed` and `search_memory` take a `project`. They then leave out what is only about other projects, and say how many that was and which projects. A decision about something unknown is included and counted.
- With `GROVEMEMORY_PROJECT`, a call that names no project gets the view of that one. It can still name another, or `*` for every project. Each answer says whose view it is. It is a view and never a wall: `statement_history` crosses projects.
- Ids are short: the beginning of the id, long enough that no other in the record begins so and a little more, and where the decisions of one message differ only at the end, the end after `..`. `statement_history` takes a whole id, a short one, or any beginning that only one has. Given one that several have, it names them and does not pick.
- Every tool answers with text alone. Claude Code hands its model the structured result of a tool and not its text when there are both. The lines above the entries have what a session needs to go on: whose view it is, how many entries there are, what was left out and why, the next page as the arguments to call with, and the cursor.
- For a replacement or repeat, `NOW` comes first if the chain leads to a decision that holds. A decision that ended another appears under `by`, without a `NOW` line. A repeat keeps the earlier decision under `by` and names the decision that ended it under `ended by`.
- `search_memory` gives a message with what was read from it. In messages and decision quotes, `[pasted]` marks lines copied from elsewhere and `[picked]` marks labels selected in a dialog. One whose decisions are all found themselves is left out. A message read only as orders for one occasion appears if it ranks first, marked `FOR THAT ONE TIME`. The tool keeps looking until it has 20 regular matches or the index has no more, before grouping messages with decisions. A winning one-time message takes an extra place. Weaker ones are omitted and the orders left out are counted. Give `once: true` to include those orders too.
- One answer has up to 30,000 characters of entries, and the rest is on the next page. An entry that is longer than that is cut there and says so. `add_note` refuses a note that would be, counted with its session, model and project, and says how long it is and how long it may be.
- A cursor names what the record held at one moment, with the clock, which decides what is stale. Page 2 onward is read at page 1's cursor, so a growing record moves nothing between pages. An item can be stored after one received later. The count shows it, and the cursor is refused, so the agent reads `what_holds` again instead of missing a change.

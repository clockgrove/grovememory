# Reading session logs

`src/logs.ts` reads what the person typed from Antigravity CLI, Claude Code, Codex and GitHub Copilot CLI logs. `src/save-logs.ts` saves it, and the record redacts each message as it is added.

For Codex and Copilot CLI, the readers keep plain and multiline text, pastes, and text sent with images or during a turn. Resuming or forking a session does not save the same message twice.

## T3 Code

GroveMemory reads the usual Claude Code, Codex and Antigravity CLI logs. It opens the local T3 Code database read-only to match each native session to its thread. Switching agents in a thread keeps each message under the agent that ran it. The thread supplies its title and project when available. A project you set for a session still takes precedence.

The reader checks each prompt against the thread's text and creation time. A user message counts as yours only when you sent it and it has no scheduled task. Codex also identifies the turn's trigger. Claude Code marks T3 Code prompts as SDK input and Antigravity CLI can lack a terminal history row. Search keeps automated prompts as messages, strips T3 Code's sender note and checks slash commands even when there is no note. Only your prompts go to the decision reader.

If the database is unavailable, the native logs remain searchable. A Codex user turn still identifies your input. The reader leaves unconfirmed SDK and Antigravity requests untyped. Once the database is readable, a full scan updates the same history entries, even for unchanged logs. See [installation checks](install.md#t3-code).

## Codex

The reader follows `sessions/YYYY/MM/DD/*.jsonl` under `CODEX_HOME` (default `~/.codex`). It reads interactive `cli` and `vscode` sessions, including saved terminal side chats. It reads prompts in `user`, `goal` and `queue` turns and older turns without a trigger. It skips exec runs, subagents and automated prompts. `--without-terminal` skips `cli` and sessions whose originator is `codex_cli_rs` or `codex-tui`, even with a `vscode` source.

For `/review` with custom instructions, the reader takes `target.instructions` from the completed `EnteredReviewMode` item in the original session. It uses that row's time and the reply before the review, even when the previous turn was automated. Reviews of uncommitted changes, a base branch or a commit add no message.

The reader skips a `UserMessage` from another `thread_id`, including the review thread's copy of the instructions. Migrated logs can give several copies the original session ID. The reader skips consecutive matching `UserMessage` items after review entry, even across the review's `task_started`. A reply, a different prompt or the next turn ends this matching. If the feeder already saved a copy as an older event or a numbered item, it keeps that record without adding the review again. That start also identifies reviews copied into a fork. Older rows without a thread ID still count. Codex gives `/init` no special mark, so the reader skips prompts beginning exactly with "Generate a file named AGENTS.md that serves as a contributor guide for this repository." A quotation after the person's own words still counts. Each skipped command starts a fresh reply, so the next message cannot answer a question from before the command. Codex does not mark queued messages, so they use the usual preceding reply.

Tests use invented messages in two Codex log formats.

- **0.177.3** writes `event_msg` rows of type `item_completed`. A `UserMessage` supplies its own item id and the text inputs, including pasted text and messages sent during a turn. Migrated logs number items from `item-1` in each session, so these ids include the session id. Images are ignored. The preceding reply combines the `AgentMessage` items since the previous prompt in log order, with the time of the last one.
- **0.145.0** uses `user_message` events. The session id, row time and a count for messages at the same time identify each prompt. Consecutive prompts can answer the same last reply from `agent_message` events or assistant `response_item` messages. When a prompt has both forms, the completed item supplies its id. If the feeder already saved the older event, it keeps that record once.

Each prompt keeps the row time, session and project from the working directory. User-role response items can contain injected instructions and are ignored. The fork's `session_meta` names its parent in `forked_from_id`. In Codex 0.180.0, `history_base.thread_id` identifies a rollout. After an edit the filename ends in `<session id>_<rollout id>.jsonl`. An edit alone creates no fork. For an edited fork, the reader follows history through earlier rollouts of the same session. The last row through `end_byte_offset` in the first rollout belonging to another session sets the shared history cutoff. The preceding reply can come from either session. If the log is missing, the reader uses the fork header time and leaves the reply unknown. In forks that copy rows, prompts from turns started before the fork are skipped. Each copied prompt starts a fresh reply. Replies from copied and automated turns still count as context. Switching a session off excludes both prompts and replies during that interval, including when a fork reads the parent log.

`grovememory setup --check` reports the Codex version and fails if an interactive log modified in the last 24 hours has user or queued turns but no recognized user message rows. Goals and shell commands alone need no user message. Even an image-only prompt counts as a recognized row.

## GitHub Copilot CLI

Under `COPILOT_HOME` (default `~/.copilot`), the feeder reads `session-state/<session id>/events.jsonl`. It uses the original `user.message` content and ignores `transformedContent`, which can include instructions added by Copilot. It keeps the timestamp, session and preceding assistant reply. The row's own id, which forks keep, identifies the message. The project follows the working directory at session start and when it changes.

Each "Forked from" marker in a `session.info` row assigns the preceding group of copied messages to its parent, even in a fork of a fork. The parent's switch at the time of typing applies. Each group starts in the folder from its parent's log header, or the fork's starting folder if that header is unavailable. When a read starts partway through a group, the reader keeps the fork's starting folder until it sees a folder change or the next group begins. A folder change within the group applies from that row onward. A cut message points to the byte in the log that supplied it, even if only the fork remains. The feeder waits for a marker or a local event before saving older rows. An outgoing "Forked this session into" notice does not change their owner.

To identify the immediate parent, the reader uses the last incoming marker naming this session as its destination before the first non-marker event newer than `session.start`. The feeder waits for that event before saving the parent of a growing log, since copied events can include an earlier fork marker. An incoming marker needs both full session ids. The reader counts an incomplete marker as damaged and skips its group of copies.

A slash and a command name alone, such as `/init`, are skipped. The reader keeps `/plan paint the gate green` and `/etc/hosts is wrong`. Copilot can log several main `assistant.turn_start` rows while answering one prompt, one per model call. For `queued` messages the reader uses the last reply before the first call of that run, even when delivery follows the final call. For `steering` messages it uses the last reply before the latest call. With no earlier reply the answer is unknown. Without a turn marker it uses the preceding reply.

When Copilot is idle, the reader keeps messages with a `clientTurnId`. Ctrl+Q can omit that ID. The reader also keeps a row with `delivery` set to `idle` and `agentMode` set to `interactive`. Without the ID, a missing mode, `plan` or `autopilot` looks like a `copilot -p` script. This means Ctrl+Q while idle in plan or autopilot mode is skipped.

Messages typed while Copilot works can lack that ID. The reader keeps them when `delivery` is `queued` or `steering`. It skips marked subagent turns and automated messages, including those marked `agentAuthored`. A background `parentAgentTaskId` can appear on typed messages too. Use `--without-terminal` to leave out Copilot CLI prompts altogether.

## Antigravity CLI

Under `~/.gemini/antigravity-cli`, GroveMemory reads `brain/<conversation>/.system_generated/logs/transcript_full.jsonl` for messages, tool calls and results. The reader removes the paired `Created At:` and `Completed At:` timestamps around tool output and picked answers. It ignores the duplicate `transcript.jsonl`. After a rewind, local search keeps both versions of a repeated step. With decisions on, other sessions can find a withdrawn message once it has been checked for permissions. A withdrawn permission stays private. For decisions, the later wording wins. A fork starts with new steps, so the feeder saves the shared messages only once.

Outside T3 Code, a `USER_EXPLICIT` / `USER_INPUT` request must match the conversation and displayed text in `history.jsonl`. The reader takes the words inside `<USER_REQUEST>`, leaving out surrounding metadata. Shell and slash commands in terminal history do not count. This keeps scripted prompts (`agy -p`), hook and system text and subagent instructions out of what you typed. A multiple-choice answer appears with its question when terminal history shows an interactive conversation, even if a slash command started the turn. After a rewind, the edited message shows the reply that preceded the restored step. With decisions on, the feeder keeps the reply a message answered and the question behind a multiple-choice answer. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as your own words.

The reader opens `conversation_summaries.db` for titles and folders and `conversations/<conversation>.db` for the original session of a fork. Both databases are read-only and optional.

## OpenCode

OpenCode has search only. The service opens `$XDG_DATA_HOME/opencode/opencode.db` (default `~/.local/share/opencode/opencode.db`) read-only, including committed changes in the live WAL. It saves progress locally by part row and update time so it can pick up new entries and completed calls. It reports missing, busy or unrecognized databases and tries again on a later scan. A populated `session_message` table is an unknown format.

History uses the session title and project directory. It omits synthetic text added by OpenCode or plugins and the task sent to a helper. A command entered with `!` appears as a run with its result. An unattended `opencode run` message looks typed because OpenCode records no difference. A child belongs to its parent. To recognize forks even after a rename, GroveMemory compares the opening messages and timestamps in the same directory and indexes the shared prefix once.

## Pi

Pi has **search only**. GroveMemory reads version 3 JSONL files under `~/.pi/agent/sessions`. `PI_CODING_AGENT_DIR` moves the agent directory. `PI_CODING_AGENT_SESSION_DIR` or Pi's `sessionDir` setting can move the sessions separately. GroveMemory checks both the folder itself and its project subfolders. GroveMemory reports unknown formats and leaves session files untouched.

Search includes every branch of the session tree, reading shared messages once. A fork counts as a copy of its original. Copied messages remain searchable even if only the fork survives. A short reply includes what the agent said on that branch. The project comes from the working directory, and the first message supplies the title when the session has no name. You can find replies, tool calls and results. A command you entered with `!` appears as run.

System and extension messages, expanded skill instructions and attached file contents do not count as typed. Requests from RPC clients count as interactive. With the [extension](install.md#pi) loaded, Pi records a note for unattended runs (`pi -p` and `--mode json`) so their prompts stay out of what you typed. **Older unattended runs look like typed messages** because Pi itself records no difference. The same applies if you disable the extension.

## Local session history

The service scans Antigravity CLI, Claude Code, Codex, Copilot CLI, OpenCode, Pi and Pi Roam for [local session history](privacy.md#local-session-history) at low priority. With search only, the feeder runs the scan itself. With decisions on, it starts a separate process for the scan. At startup it lists logs from all harnesses together and reads the most recently changed first. Half the available logical cores, rounded down to between one and six readers, share the first fill. One writer commits batches so you can search recent sessions while older logs are still being read. The store reports how many logs remain and the time since which coverage is complete.

The service watches for new and growing logs, including helpers and compressed rollouts. These go ahead of older work. One reader stays on after the first fill. To catch missed changes and retry unreadable files, the service checks all logs again after 100 times the time spent listing and checking them, with a minimum wait of 30 seconds. Reading entries does not count toward that interval.

Claude Code logs that grow are read from the last complete row boundary. The reader seeks back to earlier replies by byte position. It can scan from the start for a reply older than the saved positions. Replaced or shortened logs and changed Codex and Copilot logs are read from the beginning. When several logs contain an entry, the copy from the log with the lowest SHA-256 hash of its path wins. The same rule applies separately to results. A typed prompt takes precedence over a message with the same id. If any copy shows a call was made while collection was off or excluded, the call is discarded.

The reader skips lines longer than 64 MiB before the newline, including in Zstandard archives. It continues with the following line. The history service skips malformed rows and keeps usable blocks in a message. An unreadable file does not stop the pass. The service tries it again when its file metadata changes.

The service includes subagent logs, respects session switch intervals and ignores the decision cutoff. For an untimed Claude rename, the service skips the name if the switch was off between the surrounding timed events or after the preceding event when no later event is available. When a Codex or detached Copilot helper names a spawning session, the helper's switch or any known ancestor's switch can turn off collection for that helper. File metadata lets it skip unchanged logs. Changed logs replay by entry id, so a later result completes the existing call. If the result arrives first, the store holds its redacted ends until the call arrives, even across restarts. Shortening or deleting a log leaves earlier entries in place. If a compressed rollout ends mid-frame, the service keeps the complete rows it could decode and reads it again when it changes. SQLite indexes entry bodies, tool names and results with FTS5. Each entry includes its harness, session title, kind, helper and unattended status. A later Claude Code title or automation mark updates earlier entries, and typing by a person in that session clears unattended status. For a Claude Code title without a timestamp, the service checks the nearest timed row on each available side in the same session and file. Both must pass the switch and removal checks when both are present. A trailing title also requires the switch to be on at scan time. A human message from the phone counts as typed even when its source is `sdk`. The service checks the Codex title index and Copilot workspace files for changes independently of the logs, including when scanning an individual rollout directory. Typed entries keep what they answered, including the reply time and model when known. The SQLite rollback journal disappears after commit, so a read-only session can open the database while the service is stopped.

## Pi Roam

Pi Roam has search only. In either installation mode, GroveMemory reads each local Pi under `$XDG_DATA_HOME/pi/pis` (default `~/.local/share/pi/pis`) or `~/Library/Application Support/Pi/pis` on macOS. On each full scan it checks `server/store.sqlite` and each `workers/<session id>/store.sqlite` for changes. It reads changed databases and their write-ahead logs through private temporary copies, so SQLite never writes beside the originals. Missing, busy or unrecognized databases are reported and left alone.

Only the Pi owner's messages count as typed. Messages from other people, agents, subagents and plugins keep the author's name. The sender tag is omitted. Search includes assistant replies, tool calls and results, the session title and project. A scratch folder supplies no project. Subagent conversations are helpers and forks are copies.

## Claude Code

Setup uses a quoted `projects/*` to read each project folder and watch new ones, including remote-control logs. An empty projects directory is allowed. An individual folder argument still needs session logs.

The log's own marks decide what is the person's:

| Way | The row |
| --- | --- |
| `typed` | A `user` row whose origin is `human` |
| `mid-turn` | A `queued_command` attachment whose origin is `human`: sent while the session worked |
| `dialog` | The result of an `AskUserQuestion` call. Each answered question is a message. Each selected label has `[picked]` on every line. For multiple selections the longest matching label comes first. The remaining free answer keeps its commas. Notes have their own lines |
| `command` | `/name words`, when there are words |
| `shell` | `! words`, from the form Claude Code gives them; no real log with one has been seen |

- Left out: rows with any other origin or none, rows marked as meta, a side chain or a summary, text marked as not typed, and a picture or file alone.
- Text marked as not typed is one of the app's own buttons or notices, or a suggested reply the person picked. A picked reply would count as theirs, but no mark tells the two apart: the rows differ only in the device and route they came by, which typed messages share.
- A message answers the last thing the session had said when it was sent, which can be earlier than when it was read. That is kept whole. The message keeps the model that said it, where the log names one.
- An id comes from the row's own, which copies in resumed and forked sessions keep. So a copy counts once, a second run adds nothing, and a run that stopped goes on.
- A session can go on under another id: moved to another account, resumed as a new one or forked. The log identifies the original through copied rows or fork metadata. From these marks a `copy` item says which session it is a copy of, and until when the two are one.
- `saveMessages` saves 8 messages at once, or `atOnce`. One that fails is not saved and holds up no other. The run ends by saying how many wait and for what kind of failure, and the next run tries them again.
- It stops at once, and says why, at a failure every message would meet: a `SetupError` (a key that is missing or refused, a broken settings file), or a disk or log that cannot be used.
- Each line of a paste in Claude Code starts with `[pasted]`, even for one word. Antigravity CLI, Codex and Copilot do not mark pastes in their logs, so a paste there counts as typed. Nothing in the line ends the mark. A paste goes on to the last closing tag in the message that has its id or none, and further when it takes in the opening tag of another paste that ends later. A paste that nothing closes takes in the rest of the message. So text that looks like the app's own tags never ends a paste early, and where one id is used twice the words between the two pastes are marked too. A marked paste keeps its first 500 characters.
- After that step, a message of up to 4,000 UTF-16 units is kept whole. For a longer message the record and hook keep the beginning and end, up to 4,000 units together, with a line between them giving the full length before redaction. Known formats are checked on the whole message. Name checks see up to 300 extra units beyond each cut. A pasted line still starts with `[pasted]` even if the end starts partway through it. A cut leaves a pointer to the log row. Earlier items keep their saved text.
- How the session asked before it acted, such as `auto`, is kept as the log's own field has it. That auto mode is on or off is never written as a decision.
- The reader first uses the project the owner set for the session, then the repository of the folder the session was in at that message. If that folder is gone and the owner set no project, private history uses the repository named for that folder in Codex's `session_meta.git.repository_url` or Copilot's `session.start` context. A Codex helper can inherit the repository from its parent thread in the same folder. When Copilot changes folders, only a repository named in the new context applies. These fallbacks do not apply to messages saved in the record. The session's title and where it worked last are kept beside it, to tell what a decision is about.
- **A program can type for the person,** as one does that restarts or moves their sessions and leaves each a note. The log can't tell that from their own typing at the terminal: both have the same marks. It does tell both from what is typed in the app. So `--without-terminal` leaves out what came in at the terminal, for an owner who types only in the app. Give it to `dream` and to the hook alike. One thing slips through: a prompt that reaches a session at work has no mark of where it was typed.
- Nothing is left out or joined because the same words stand in several sessions. People do that themselves: they send one instruction to three sessions, or say "yes" in each, and mean another thing every time.

### Past sessions as entries

`codexEntries` in `src/codex-entries.ts` reads Codex `sessions` folders or directories of rollouts. It reads both plain and Zstandard-compressed rollouts. Saving typed messages still reads only plain logs. The last name for a thread in `session_index.jsonl` supplies its title. A typed entry's `legacyIds` lists any older record ids for that prompt. Assistant statements come from response items, so the completed event for the same statement adds no copy. An exec session has `unattended` set. A helper carries its thread id in `helper`. Both give prompts as messages.

`copilotEntries` in `src/copilot-entries.ts` reads Copilot `session-state` or individual session folders. The name in `workspace.yaml` supplies the title. Subagent turns carry their agent id in `helper`, or their own session id for a detached session. Their prompts and messages from other agents have kind `message`. An idle prompt without a client turn ID in plan or autopilot mode or with no mode counts as a `copilot -p` message. All entries in its session have `unattended` set. Copied events belong to the session named by their fork marker.

`claudeEntries` in `src/claude-entries.ts` reads Claude project folders or a quoted `projects/*`. It returns the private, unredacted entries defined in `src/entries.ts`, oldest first. Each has its own time, id, session, harness, project when known and the session's last custom title when present. Copies share ids. Compaction summaries and task notifications supply no entries.

- `typed` uses the message reader's ids, answer context, paste handling and exclusions, including `withoutTerminal` and the owner's `not-mine` file. Each answered dialog question takes the place of the call.
- `said` is one assistant text block. A row can hold several statements and calls.
- `message` carries a peer's words, including those queued during a turn. Helper logs under `subagents`, and those of a workflow's agents in `subagents/workflows/<run>`, carry the helper id. An SDK prompt without a person as its origin, or an explicit noninteractive mark, identifies an unattended session, unless a person typed in it too. Prompts in either are messages. Saving the person's words still skips helper files.
- `run` keeps the tool name and input. Its call id stays the same when a result arrives. A completed call gives elapsed milliseconds and counts as failed when the result says so. GroveMemory shell calls and calls to the `grovememory` MCP server omit output. Other results keep up to 700 UTF-16 units from the start and 400 from the end without overlap or broken characters. A line reading `[cut from N characters]` separates the two ends of a cut result and gives its original length. The symbol `wholeResult` holds the entire text for checking secrets before cutting. Never store that field or write entries directly.

## Projects and GitHub

The session's folder, files it works on, directories it enters, pull request links and explicit repository arguments supply project names. In `gh` commands, `gh api --paginate repos/robin/kiln/issues`, `gh pr list --repo robin/kiln` and `gh issue list -R robin/kiln` name a repository. Other programs' options such as `cp -R src/page dist/` do not. A path like `~/repos/kiln/src/glaze.ts` alone supplies no repository address and never goes to GitHub.

Saving messages does not depend on GitHub. With no `gh`, no login, no connection or an exhausted hourly limit, the reader uses the name in the log, or the feeder's last answer if it has one. The feeder reports failed lookups and recovery in health under `github_names`. The command-line readers warn on standard error. A name lookup has one second. After two failures in a scan the reader uses local names for the remaining unknown addresses. The feeder tries unresolved names again as new messages arrive. A GitHub 404 is an answer for that scan's cache. The feeder refreshes names each day.

When GitHub gives a changed name, a message about that project carries both names in its `renamed` pairs. Decision reading and [GitHub evidence](evidence.md) can then match the former name. A row keeps its original id. Earlier messages stay as written and are saved only once.

## After a delivery

At startup and once a day the feeder matches the event log to session logs. With a server, it waits for the full sync to download tool events and apply switches. It takes what followed a hook delivery, a draw with `holdBack` set, or a tool answer with decisions or messages found by search. Several before the same response share an extract. The first available stretch runs from the first visible assistant action strictly afterwards through the next 24 hours, ending earlier at the next delivery or the length limit. An unfinished response waits for a later scan. A later event cannot split an already saved stretch. A failed redaction leaves that stretch for another scan while others continue. Like message saves, extract redaction counts toward spending and continues at the daily limit.

An extract includes assistant text and tool names with up to 160 characters of description, target, search terms, program name or argument names. File bodies, shell arguments, thinking blocks and tool results are left out. Collection requires a connected session, respects the session switch history and stops while the memory is off. See [the record](record.md) for retention and [redaction](redaction.md) for the privacy limits.

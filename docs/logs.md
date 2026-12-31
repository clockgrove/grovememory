# Reading session logs

`src/logs.ts` reads what the person typed from Claude Code, Codex and GitHub Copilot CLI logs. `src/save-logs.ts` saves it, and the record redacts each message as it is added.

For Codex and Copilot CLI, the readers keep plain and multiline text, pastes, and text sent with images or during a turn. Resuming or forking a session does not save the same message twice.

## Codex

The reader follows `sessions/YYYY/MM/DD/*.jsonl` under `CODEX_HOME` (default `~/.codex`). It reads interactive `cli` and `vscode` sessions, including saved terminal side chats. It reads prompts in `user`, `goal` and `queue` turns and older turns without a trigger. It skips exec runs, subagents and automated prompts. `--without-terminal` skips `cli` and sessions whose originator is `codex_cli_rs` or `codex-tui`, even with a `vscode` source.

For `/review` with custom instructions, the reader takes `target.instructions` from the completed `EnteredReviewMode` item in the original session. It uses that row's time and the reply before the review, even when the previous turn was automated. Reviews of uncommitted changes, a base branch or a commit add no message.

The reader skips a `UserMessage` from another `thread_id`, including the review thread's copy of the instructions. Migrated logs can give several copies the original session ID. The reader skips consecutive matching `UserMessage` items after review entry, even across the review’s `task_started`. A reply, a different prompt or the next turn ends this matching. If the feeder already saved a copy as an older event or a numbered item, it keeps that record without adding the review again. That start also identifies reviews copied into a fork. Older rows without a thread ID still count. Codex gives `/init` no special mark, so the reader skips prompts beginning exactly with “Generate a file named AGENTS.md that serves as a contributor guide for this repository.” A quotation after the person's own words still counts. Each skipped command starts a fresh reply, so the next message cannot answer a question from before the command. Codex does not mark queued messages, so they use the usual preceding reply.

Tests use invented messages in two Codex log formats.

- **0.177.3** writes `event_msg` rows of type `item_completed`. A `UserMessage` supplies its own item id and the text inputs, including pasted text and messages sent during a turn. Migrated logs number items from `item-1` in each session, so these ids include the session id. Images are ignored. The preceding reply combines the `AgentMessage` items since the previous prompt in log order, with the time of the last one.
- **0.145.0** uses `user_message` events. The session id, row time and a count for messages at the same time identify each prompt. Consecutive prompts can answer the same last reply from `agent_message` events or assistant `response_item` messages. When a prompt has both forms, the completed item supplies its id. If the feeder already saved the older event, it keeps that record once.

Each prompt keeps the row time, session and project from the working directory. User-role response items can contain injected instructions and are ignored. The fork's `session_meta` names its parent in `forked_from_id`. In Codex 0.180.0, `history_base.thread_id` identifies a rollout. After an edit the filename ends in `<session id>_<rollout id>.jsonl`. An edit alone creates no fork. For an edited fork, the reader follows history through earlier rollouts of the same session. The last row through `end_byte_offset` in the first rollout belonging to another session sets the shared history cutoff. The preceding reply can come from either session. If the log is missing, the reader uses the fork header time and leaves the reply unknown. In forks that copy rows, prompts from turns started before the fork are skipped. Each copied prompt starts a fresh reply. Replies from copied and automated turns still count as context. Switching a session off excludes both prompts and replies during that interval, including when a fork reads the parent log.

`grovememory setup --check` reports the Codex version and fails if an interactive log modified in the last 24 hours has user or queued turns but no recognized user message rows. Goals and shell commands alone need no user message. Even an image-only prompt counts as a recognized row.

## GitHub Copilot CLI

Under `COPILOT_HOME` (default `~/.copilot`), the feeder reads `session-state/<session id>/events.jsonl`. It uses the original `user.message` content and ignores `transformedContent`, which can include instructions added by Copilot. It keeps the timestamp, session and preceding assistant reply. The row's own id, which forks keep, identifies the message. The project follows the working directory at session start and when it changes.

Each “Forked from” marker in a `session.info` row assigns the preceding group of copied messages to its parent, even in a fork of a fork. The parent's switch at the time of typing applies. Each group starts in the folder from its parent's log header, or the fork's starting folder if that header is unavailable. When a read starts partway through a group, the reader keeps the fork's starting folder until it sees a folder change or the next group begins. A folder change within the group applies from that row onward. A cut message points to the byte in the log that supplied it, even if only the fork remains. The feeder waits for a marker or a local event before saving older rows. An outgoing “Forked this session into” notice does not change their owner.

To identify the immediate parent, the reader uses the last incoming marker naming this session as its destination before the first non-marker event newer than `session.start`. The feeder waits for that event before saving the parent of a growing log, since copied events can include an earlier fork marker. An incoming marker needs both full session ids. The reader counts an incomplete marker as damaged and skips its group of copies.

A slash and a command name alone, such as `/init`, are skipped. The reader keeps `/plan paint the gate green` and `/etc/hosts is wrong`. Copilot can log several main `assistant.turn_start` rows while answering one prompt, one per model call. For `queued` messages the reader uses the last reply before the first call of that run, even when delivery follows the final call. For `steering` messages it uses the last reply before the latest call. With no earlier reply the answer is unknown. Without a turn marker it uses the preceding reply.

When Copilot is idle, the reader keeps messages with a `clientTurnId`. Ctrl+Q can omit that ID. The reader also keeps a row with `delivery` set to `idle` and `agentMode` set to `interactive`. Without the ID, a missing mode, `plan` or `autopilot` looks like a `copilot -p` script. This means Ctrl+Q while idle in plan or autopilot mode is skipped.

Messages typed while Copilot works can lack that ID. The reader keeps them when `delivery` is `queued` or `steering`. It skips marked subagent turns and automated messages, including those marked `agentAuthored`. A background `parentAgentTaskId` can appear on typed messages too. Use `--without-terminal` to leave out Copilot CLI prompts altogether.

## Local session history

The service scans Claude Code, Codex and Copilot CLI for [local session history](privacy.md#local-session-history) at low priority in a separate process. It starts at service startup and checks again 30 seconds after each pass. It includes subagent logs, respects session switch intervals and ignores the decision cutoff. When a Codex or detached Copilot helper names a spawning session, the helper’s switch or any known ancestor’s switch can turn off collection for that helper. File metadata lets it skip unchanged logs. Changed logs replay by entry id, so a later result completes the existing call. If the result arrives first, the store holds its redacted ends until the call arrives, even across restarts. Shortening or deleting a log leaves earlier entries in place. If a compressed rollout ends mid-frame, the service keeps the complete rows it could decode and reads it again when it changes. SQLite keeps the text once with an FTS5 word index and supports pattern matches on the text. Its rollback journal disappears after commit, so a read-only session can open the database while the service is stopped.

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
- Each line of a paste in Claude Code starts with `[pasted]`, even for one word. Codex and Copilot do not mark pastes in their logs, so a paste there counts as typed. Nothing in the line ends the mark. A paste goes on to the last closing tag in the message that has its id or none, and further when it takes in the opening tag of another paste that ends later. A paste that nothing closes takes in the rest of the message. So text that looks like the app's own tags never ends a paste early, and where one id is used twice the words between the two pastes are marked too. A marked paste keeps its first 500 characters.
- After that step, a message of up to 4,000 UTF-16 units is kept whole. For a longer message the record and hook keep the beginning and end, up to 4,000 units together, with a line between them giving the full length before redaction. Known formats are checked on the whole message. Name checks see up to 300 extra units beyond each cut. A pasted line still starts with `[pasted]` even if the end starts partway through it. A cut leaves a pointer to the log row. Earlier items keep their saved text.
- How the session asked before it acted, such as `auto`, is kept as the log's own field has it. That auto mode is on or off is never written as a decision.
- The reader first uses the project the owner set for the session, then the repository of the folder the session was in at that message. If that folder is gone and the owner set no project, private history uses the repository named for that folder in Codex’s `session_meta.git.repository_url` or Copilot’s `session.start` context. A Codex helper can inherit the repository from its parent thread in the same folder. When Copilot changes folders, only a repository named in the new context applies. These fallbacks do not apply to messages saved in the record. The session's title and where it worked last are kept beside it, to tell what a decision is about.
- **A program can type for the person,** as one does that restarts or moves their sessions and leaves each a note. The log can't tell that from their own typing at the terminal: both have the same marks. It does tell both from what is typed in the app. So `--without-terminal` leaves out what came in at the terminal, for an owner who types only in the app. Give it to `dream` and to the hook alike. One thing slips through: a prompt that reaches a session at work has no mark of where it was typed.
- Nothing is left out or joined because the same words stand in several sessions. People do that themselves: they send one instruction to three sessions, or say "yes" in each, and mean another thing every time.

### Past sessions as entries

`codexEntries` in `src/codex-entries.ts` reads Codex `sessions` folders or directories of rollouts. It reads both plain and Zstandard-compressed rollouts. Saving typed messages still reads only plain logs. The last name for a thread in `session_index.jsonl` supplies its title. A typed entry's `legacyIds` lists any older record ids for that prompt. Assistant statements come from response items, so the completed event for the same statement adds no copy. An exec session has `unattended` set. A helper carries its thread id in `helper`. Both give prompts as messages.

`copilotEntries` in `src/copilot-entries.ts` reads Copilot `session-state` or individual session folders. The name in `workspace.yaml` supplies the title. Subagent turns carry their agent id in `helper`, or their own session id for a detached session. Their prompts and messages from other agents have kind `message`. An idle prompt without a client turn ID in plan or autopilot mode or with no mode counts as a `copilot -p` message. All entries in its session have `unattended` set. Copied events belong to the session named by their fork marker.

`claudeEntries` in `src/claude-entries.ts` reads Claude project folders or a quoted `projects/*`. It returns the private, unredacted entries defined in `src/entries.ts`, oldest first. Each has its own time, id, session, harness, project when known and the session's last custom title when present. Copies share ids. Compaction summaries and task notifications supply no entries.

- `typed` uses the message reader's ids, answer context, paste handling and exclusions, including `withoutTerminal` and the owner's `not-mine` file. Each answered dialog question takes the place of the call.
- `said` is one assistant text block. A row can hold several statements and calls.
- `message` carries a peer's words, including those queued during a turn. Helper logs under `subagents` carry the helper id. An SDK prompt without a person as its origin, or an explicit noninteractive mark, identifies an unattended session, unless a person typed in it too. Prompts in either are messages. Saving the person's words still skips helper files.
- `run` keeps the tool name and input. Its call id stays the same when a result arrives. A completed call gives elapsed milliseconds and counts as failed when the result says so. GroveMemory shell calls and calls to the `grovememory` MCP server omit output. Other results keep up to 700 UTF-16 units from the start and 400 from the end without overlap or broken characters. A line reading `[cut from N characters]` separates the two ends of a cut result and gives its original length. The symbol `wholeResult` holds the entire text for checking secrets before cutting. Never store that field or write entries directly.

## Projects and GitHub

The session's folder, files it works on, directories it enters, pull request links and explicit repository arguments supply project names. In `gh` commands, `gh api --paginate repos/robin/kiln/issues`, `gh pr list --repo robin/kiln` and `gh issue list -R robin/kiln` name a repository. Other programs' options such as `cp -R src/page dist/` do not. A path like `~/repos/kiln/src/glaze.ts` alone supplies no repository address and never goes to GitHub.

Saving messages does not depend on GitHub. With no `gh`, no login, no connection or an exhausted hourly limit, the reader uses the name in the log, or the feeder's last answer if it has one. The feeder reports failed lookups and recovery in health under `github_names`. The command-line readers warn on standard error. A name lookup has one second. After two failures in a scan the reader uses local names for the remaining unknown addresses. The feeder tries unresolved names again as new messages arrive. A GitHub 404 is an answer for that scan's cache. The feeder refreshes names each day.

When GitHub gives a changed name, a message about that project carries both names in its `renamed` pairs. Decision reading and [GitHub evidence](evidence.md) can then match the former name. A row keeps its original id. Earlier messages stay as written and are saved only once.

## After a delivery

At startup and once a day the feeder matches the event log to session logs. With a server, it waits for the full sync to download tool events and apply switches. It takes what followed a hook delivery, a draw with `holdBack` set, or a tool answer with decisions or messages found by search. Several before the same response share an extract. The first available stretch runs from the first visible assistant action strictly afterwards through the next 24 hours, ending earlier at the next delivery or the length limit. An unfinished response waits for a later scan. A later event cannot split an already saved stretch. A failed redaction leaves that stretch for another scan while others continue. Like message saves, extract redaction counts toward spending and continues at the daily limit.

An extract includes assistant text and tool names with up to 160 characters of description, target, search terms, program name or argument names. File bodies, shell arguments, thinking blocks and tool results are left out. Collection requires a connected session, respects the session switch history and stops while the memory is off. See [the record](record.md) for retention and [redaction](redaction.md) for the privacy limits.

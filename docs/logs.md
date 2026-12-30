# Reading session logs

`src/logs.ts` reads what the person typed from Claude Code, Codex and GitHub Copilot CLI logs. `src/save-logs.ts` saves it, and the record redacts each message as it is added.

## Codex

The reader follows `sessions/YYYY/MM/DD/*.jsonl` under `CODEX_HOME` (default `~/.codex`). It accepts interactive CLI and VS Code sources from `session_meta`, skipping exec runs and subagents. Only `event_msg` entries of type `user_message` supply the person’s words. User-role response items can include injected instructions and are ignored. Each message keeps its timestamp and session, the project found from the working directory and the preceding assistant reply. The session id and the time of the row identify the message on later scans, with a count when two have the same time. A fork can start with a copy of the original's rows. Turns that started before the session did are such copies and are left out. `--without-terminal` skips CLI prompts.

## GitHub Copilot CLI

Under `COPILOT_HOME` (default `~/.copilot`), the feeder reads `session-state/<session id>/events.jsonl`. It uses the original `user.message` content and ignores `transformedContent`, which can include instructions added by Copilot. It keeps the timestamp, session and preceding assistant reply. The row's own id, which forks keep, identifies the message. The project follows the working directory at session start and when it changes.

When Copilot is idle, the reader requires a `clientTurnId` to distinguish typed prompts from `copilot -p` runs. Messages typed while Copilot works can lack that ID. The reader keeps them when `delivery` is `queued` or `steering`. It skips marked subagent turns and automated messages, including those marked `agentAuthored`. A background `parentAgentTaskId` can appear on typed messages too. Use `--without-terminal` to leave out Copilot CLI prompts altogether.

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
- A session can go on under another id: moved to another account, resumed as a new one or forked. Its log then starts with rows of the original, each marked with the session it is from. From these marks a `copy` item says which session it is a copy of, and until when the two are one.
- `saveMessages` saves 8 messages at once, or `atOnce`. One that fails is not saved and holds up no other. The run ends by saying how many wait and for what kind of failure, and the next run tries them again.
- It stops at once, and says why, at a failure every message would meet: a `SetupError` (a key that is missing or refused, a broken settings file), or a disk or log that cannot be used.
- Each line of a paste in Claude Code starts with `[pasted]`, even for one word. Codex and Copilot do not mark pastes in their logs, so a paste there counts as typed. Nothing in the line ends the mark. A paste goes on to the last closing tag in the message that has its id or none, and further when it takes in the opening tag of another paste that ends later. A paste that nothing closes takes in the rest of the message. So text that looks like the app's own tags never ends a paste early, and where one id is used twice the words between the two pastes are marked too. A paste keeps up to 500 characters and a message up to 4,000, with a pointer to the row when cut. Earlier items keep their saved text.
- How the session asked before it acted, such as `auto`, is kept as the log's own field has it. That auto mode is on or off is never written as a decision.
- The project is the one the owner set for the session, or the repository of the folder the session was in at that message, or unknown. The session's title and where it worked last are kept beside it, to tell what a decision is about.
- **A program can type for the person,** as one does that restarts or moves their sessions and leaves each a note. The log can't tell that from their own typing at the terminal: both have the same marks. It does tell both from what is typed in the app. So `--without-terminal` leaves out what came in at the terminal, for an owner who types only in the app. Give it to `dream` and to the hook alike. One thing slips through: a prompt that reaches a session at work has no mark of where it was typed.
- Nothing is left out or joined because the same words stand in several sessions. People do that themselves: they send one instruction to three sessions, or say "yes" in each, and mean another thing every time.

## Projects and GitHub

The session's folder, files it works on, directories it enters, pull request links and explicit repository arguments supply project names. In `gh` commands, `gh api --paginate repos/robin/kiln/issues`, `gh pr list --repo robin/kiln` and `gh issue list -R robin/kiln` name a repository. Other programs' options such as `cp -R src/page dist/` do not. A path like `~/repos/kiln/src/glaze.ts` alone supplies no repository address and never goes to GitHub.

Saving messages does not depend on GitHub. With no `gh`, no login, no connection or an exhausted hourly limit, the reader uses the name in the log, or the feeder's last answer if it has one. The feeder reports failed lookups and recovery in health under `github_names`. The command-line readers warn on standard error. A name lookup has one second. After two failures in a scan the reader uses local names for the remaining unknown addresses. The feeder tries unresolved names again as new messages arrive. A GitHub 404 is an answer for that scan's cache. The feeder refreshes names each day.

When GitHub gives a changed name, a message about that project carries both names in its `renamed` pairs. Decision reading and [GitHub evidence](evidence.md) can then match the former name. A row keeps its original id. Earlier messages stay as written and are saved only once.

## After a delivery

At startup and once a day the feeder matches the event log to session logs. With a server, it waits for the full sync to download tool events and apply switches. It takes what followed a hook delivery, a draw with `holdBack` set, or a tool answer with decisions or messages found by search. Several before the same response share an extract. The first available stretch runs from the first visible assistant action strictly afterwards through the next 24 hours, ending earlier at the next delivery or the length limit. An unfinished response waits for a later scan. A later event cannot split an already saved stretch. A failed redaction leaves that stretch for another scan while others continue. Like message saves, extract redaction counts toward spending and continues at the daily limit.

An extract includes assistant text and tool names with up to 160 characters of description, target, search terms, program name or argument names. File bodies, shell arguments, thinking blocks and tool results are left out. Collection requires a connected session, respects the session switch history and stops while the memory is off. See [the record](record.md) for retention and [redaction](redaction.md) for the privacy limits.

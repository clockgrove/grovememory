# What leaves your computer

With [search only](install.md#install), the service makes no network requests. It keeps [local session history](#local-session-history). If you enable decisions later, setup shows the cost of reading the original logs still on disk.

**What GroveMemory reads for decisions.** The session logs of Antigravity CLI, Claude Code, Codex and Copilot CLI, for all projects on this computer, whether or not a session is connected: what you type, and the reply that it answers. It never changes those logs. [Which messages count](logs.md)

**What stays here.** The memory, its search index and the search itself. Before anything is sent, GroveMemory takes out known secrets, random strings and the words on [your own list](redaction.md).

## Who can search and hear updates

With search only, sessions connect automatically. Any shell running as you can use the four past session tools, even without a session id. The hook gives search instructions and never sends past passages on its own.

With decisions, setup asks whether new sessions should connect automatically (default yes). **Connected sessions hear what you type in other sessions.** Automatic connection waits for evidence of an interactive run in the log. Unattended runs need a manual connection. If you decline or have never answered, only sessions connected by hand and their copies hear updates. Connecting never transfers permission.

Use `grovememory connect off` in a session to stop delivery and commands that use that session’s id. Copies inherit that choice until switched separately. The [page switch and global pause](hook.md) also apply to automatic connections. Disconnecting leaves the history on disk.

Even with decisions on, any shell running as you can set `OPENCODE=1` or `GROVEMEMORY_PI_ROAM=1` and use the four [past session tools](tools.md#past-sessions) without a session id. This gives search only. Switching off one session cannot stop these searches. Use the [global switch](hook.md) to stop them.

## Local session history

For frequent searches through long histories, [better ordering](search.md#better-ordering-for-past_find) uses the graphics card. Setup downloads the model (300 MB on Linux, 600 MB on Apple silicon), NVIDIA files on Linux (713 MB) and GroveIndex if needed (allow 350 MB). These downloads contain no session data. At search time the question and visible passages go over a private Unix socket to the history service on this computer. It accepts at most 1 MiB per request, returns only scores and saves a duration. It has no network listener. Turn it off with `grovememory rerank off` or add `--remove` to delete its files.

The background service keeps your past sessions searchable. It reads the logs of Claude Code, Codex, Copilot CLI, Antigravity CLI and Pi, along with the local databases of OpenCode and [Pi Roam](logs.md#pi-roam). It copies what you typed, what agents said, the commands they ran and parts of the results into `record.sessions/history.sqlite` beside the record. OpenCode sessions are used for search only.

Pi Roam has search only. History includes messages from other participants under their names. Only sessions stored on this computer are read.

[Pi](logs.md#pi) has search only. Its messages stay out of the record used for decisions.

Antigravity's app and IDE share the CLI's [MCP server settings](install.md#antigravity-cli). In search-only mode, clients without a conversation ID can search even if you switch off one session. The [global switch](hook.md) stops them too. With decisions enabled, unidentified Antigravity calls get nothing.

For [T3 Code](logs.md#t3-code), GroveMemory reads the local database to match messages to their senders, titles and projects. It does not write to that database. For Antigravity CLI outside T3 Code, GroveMemory checks [requests against terminal history](logs.md#antigravity-cli) before counting them as typed. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as your own words.

- **It stays on this computer.** None of it goes to a hosted model, the record, usage reporting or the web app. When an agent [searches it](tools.md#past-sessions), its harness can send what it found to its own model, like everything else in that session.
- **Known secrets are removed first**, by the same local checks as for decisions: known formats, random strings and the words in `remove.txt`. Names of people can remain. After you add a word, `grovememory redact-again` applies it to what is already there.
- **It outlives the original logs.** Some agents delete theirs after a while. Entries here stay until you remove them.
- **It covers every project and session** on this computer, connected or not, also from before the day you chose for decisions.

### Remove history

| Command | What it removes |
| --- | --- |
| `grovememory erase --history session <id>` | A session with its helper agents, for good |
| `grovememory erase --history project <name>` | A project's history so far. New work can still appear |
| `grovememory erase --history exclude <name>` | A project's history, now and from then on |
| `grovememory erase --history before YYYY-MM-DD` | Everything before that day in the configured time zone, also titles given before it |

Each of these also clears replies that were copied into other sessions. Removed history isn't read in again. The original logs and your decisions stay as they are. Project names are those in [session logs](logs.md).

Erasing a single message by its id removes its entry and the current title of its session, since the title may have been made from it. The session then goes by the start of its id until it gets a new title. An agent may have repeated the words later on. To be sure of those too, remove the whole session.

`grovememory uninstall` keeps the history and tells you where it is. `grovememory uninstall --delete-record` removes it.

## Hosted processing

**What hosted models see**, through the gateway you chose:

- **Your messages**, to find names and addresses and take them out. Every later step gets the text without them.
- **Decisions and the conversation around them**, to tell what holds. With them go the titles of what was merged, closed or released on GitHub in the repositories they are about.
- **Your prompt**, when a connected session has more decisions than fit. A model then picks those that bear on it. This text can still have names in it.
- **A short extract of what Claude Code does after it was told something**: its text, tool names, short descriptions, file paths, search terms and program names, but no file contents, shell arguments or tool results. One model takes out names, then others judge whether the memory helped. Setting [`judging-limit`](settings.md) to 0 stops the judging once the service restarts, and disconnecting the session stops the extracts.

**What your other sessions see.** What you typed a moment ago can reach them before names are taken out.

**What can slip through.** Passphrases, names inside code, shared links and details that identify you by context. Read [what redaction misses](redaction.md) before you let it read old history.

## With the optional web app

A copy of the memory and its search index is in your own Cloudflare account, behind your own sign-in. What you type on the [web app](web-app.md) reaches that server before your computer checks it for names.

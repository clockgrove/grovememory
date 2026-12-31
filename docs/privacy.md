# What leaves your computer

With [search only](install.md#install), the service makes no network requests. It keeps [local session history](#local-session-history). If you enable decisions later, setup shows the cost of reading the original logs still on disk.

**What GroveMemory reads.** The session logs of Claude Code, Codex and Copilot CLI, for all projects on this computer, whether or not a session is connected: what you type, and the reply that it answers. It never changes those logs. [Which messages count](logs.md)

**What stays here.** The memory, its search index and the search itself. Before anything is sent, GroveMemory takes out known secrets, random strings and the words on [your own list](redaction.md).

## Local session history

The service also keeps entries from Claude Code, Codex and Copilot CLI, including helper agents, in `record.sessions/history.sqlite` beside the record. This includes your messages, agent statements, commands, tool inputs and parts of tool results. Each entry identifies the harness and carries the session title when known. Messages you type include the reply or question you answered, its time and model when available. Removing history before a date also clears a copied reply if any part of it predates the cutoff. The same local checks, erasure and `grovememory redact-again` cover this text. It includes sessions before the start date for decisions. Entries **outlive the harness’s own logs**. The service checks known formats, random strings and `remove.txt` locally. Names can remain. The store stays on your computer. GroveMemory sends none of its text to a model, the record, usage reporting or sync. An agent can read it with the four [local history tools](tools.md#past-sessions). As with other tool answers, the harness can send what it reads to its model.

Reader threads check and redact whole values before handing text to the writer. To continue a Claude Code log, the database keeps file identity and size, byte positions, times, counters, flags and hashes of identifiers and of the bytes at the checkpoint. These checkpoints contain no log text. A changed file identity, a cut or a failed checkpoint check makes the reader start over.

The empty `record.sessions/history.gate` lock file gives an erase, limit or redaction command the next turn after the current write transaction. The service holds an exclusive lock on the empty `record.sessions/history.service` file so readers can tell when it stops. SQLite removes its rollback journal after commit. Read-only sessions can search while the service fills the store and after it stops. If a commit was interrupted, restart the service to recover the database before reading it. Deleting the history on uninstall removes both lock files too.

Removing history before a day also removes earlier session titles. For an untimed Claude Code title the service uses the surrounding events. For a Codex or Copilot title without a date it uses the file modification time. A log need not say which message supplied its title, so erasing a message clears the session’s current title. The tools show the first 12 characters of the session id until a newer title with different text appears. The store remembers the title’s order and a hash to prevent a replay from restoring it.

Erasing a message by id also removes its history entry, including when this computer learns of the erasure from the server. An agent may have repeated the erased words later in the session. To remove the whole session, including those repetitions, use the first command below. Substitute your session id, project name or day.

| Command | Effect on local history |
| --- | --- |
| `grovememory erase --history session <id>` | Remove the session and ignore further entries for that id. This includes nested helpers linked to the session, even if an intermediate log was deleted after the service read it. |
| `grovememory erase --history project <name>` | Remove the project's existing history. New work can still appear. |
| `grovememory erase --history before YYYY-MM-DD` | Remove entries earlier than midnight at the start of the day in the configured time zone. |
| `grovememory erase --history exclude <name>` | Remove the project and leave it out from then on. |

These commands leave the original logs and decision record alone. Use the repository name as in [session logs](logs.md). Erasing a session clears replies copied from it or its helpers into other sessions, including forks in Claude Code, Codex and Copilot. Removing or excluding a project also clears replies copied from it into messages in other projects. The store remembers removals across scans. Uninstall lists the retained store. `grovememory uninstall --delete-record` removes it, including its local exclusion rules.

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

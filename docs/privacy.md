# What leaves your computer

**What GroveMemory reads.** The session logs of Claude Code, Codex and Copilot CLI, for all projects on this computer, whether or not a session is connected: what you type, and the reply that it answers. It never changes those logs. [Which messages count](logs.md)

**What stays here.** The memory, its search index and the search itself. Before anything is sent, GroveMemory takes out known secrets, random strings and the words on [your own list](redaction.md).

**What hosted models see**, through the gateway you chose:

- **Your messages**, to find names and addresses and take them out. Every later step gets the text without them.
- **Decisions and the conversation around them**, to tell what holds. With them go the titles of what was merged, closed or released on GitHub in the repositories they are about.
- **Your prompt**, when a connected session has more decisions than fit. A model then picks those that bear on it. This text can still have names in it.
- **A short extract of what Claude Code does after it was told something**: its text, tool names, short descriptions, file paths, search terms and program names, but no file contents, shell arguments or tool results. One model takes out names, then others judge whether the memory helped. Setting [`judging-limit`](settings.md) to 0 stops the judging once the service restarts, and disconnecting the session stops the extracts.

**What your other sessions see.** What you typed a moment ago can reach them before names are taken out.

**What can slip through.** Passphrases, names inside code, shared links and details that identify you by context. Read [what redaction misses](redaction.md) before you let it read old history.

## With the optional web app

A copy of the memory and its search index is in your own Cloudflare account, behind your own sign-in. What you type on the [web app](web-app.md) reaches that server before your computer checks it for names.

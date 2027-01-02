---
name: grovememory-doctor
description: Finds out why GroveMemory forgot a decision, recalled something wrong, sends no updates or costs too much, and names the smallest repair. Use when shared memory across coding sessions misbehaves or its charges look high. Not for an agent's own memory or instruction files, general debugging, database tuning or searching documents.
license: MIT
---

# Diagnose GroveMemory

For T3 Code with Claude Code, Codex or Antigravity CLI, check the T3 Code line in `grovememory setup --check`. A missing database is normal without T3 Code. Check `T3CODE_HOME` if the person moved it. Search can show unconfirmed prompts as messages until the next scan with a readable database.

OpenCode has search only. Run `grovememory setup --check` to check its database and local instructions. OpenCode supplies no session id and needs no connection hook.

Pi has search only. Check that setup found the extension and Pi loaded it in a new session.

Pi Roam has search only. Check the instructions in `~/.config/pi/AGENTS.md`. There are no hooks or decision updates to diagnose.

For Antigravity CLI, run setup checks in a terminal. Check the MCP server and optional search rules alongside the `SessionStart` and `PreInvocation` hooks. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as the person's own words.

1. Run `grovememory setup --check`, in Codex outside the sandbox. If a line fails, repair that first.
2. Match the symptom, then follow its section in [reference.md](reference.md).

| Symptom | Find out |
| --- | --- |
| Forgot a decision | Was it captured, judged and delivered? The first step that is missing is the fault |
| Gave a wrong answer | Was it replaced, in another project, or only a session's note? |
| Sends nothing | Is the session connected, the service running and the hook called? |
| Cannot find a past session | Is the service running, has it read that log, or was the history removed? |
| Costs too much | Which of reading, judging and prompt lookups grew? |

3. Report the step that failed, the evidence and the smallest repair. After the repair, check that it works.

## Check the connection

`grovememory connect` shows the default and only the sessions switched by hand. A missing id can be connected. Search only connects automatically and past tools work even without a session id. With decisions, automatic connection needs a yes in setup and log evidence of an interactive session. No answer means manual connection, as do unattended runs. Check for an inherited `connect off`, a page switch or the global `off` file before suggesting a change.

## In Codex

- `grovememory setup --check` also shows whether the hooks are trusted. Without that, sessions in Codex hear nothing. The person trusts them under `/hooks`.
- "Cannot reach" with a folder or a server is Codex's sandbox and no fault. Ask for approval to run the same command outside it.

## Rules

- Get the person's yes before you change a setting, restart the service or cause spending.
- Report counts, times, ids and error kinds. NEVER print keys or raw log lines, or copy messages into files or issues. Quote a decision only to the person, when the problem is that decision.
- NEVER edit or delete files of the record.

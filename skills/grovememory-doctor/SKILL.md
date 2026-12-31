---
name: grovememory-doctor
description: Finds out why GroveMemory forgot a decision, recalled something wrong, sends no updates or costs too much, and names the smallest repair. Use when shared memory across coding sessions misbehaves or its charges look high. Not for an agent's own memory or instruction files, general debugging, database tuning or searching documents.
license: MIT
---

# Diagnose GroveMemory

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

## In Codex

- `grovememory setup --check` also shows whether the hooks are trusted. Without that, sessions in Codex hear nothing. The person trusts them under `/hooks`.
- "Cannot reach" with a folder or a server is Codex's sandbox and no fault. Ask for approval to run the same command outside it.

## Rules

- Get the person's yes before you change a setting, restart the service or cause spending.
- Report counts, times, ids and error kinds. NEVER print keys or raw log lines, or copy messages into files or issues. Quote a decision only to the person, when the problem is that decision.
- NEVER edit or delete files of the record.

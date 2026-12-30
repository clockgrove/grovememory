---
name: grovememory-doctor
description: Finds out why GroveMemory forgot a decision, recalled something wrong, sends no updates or costs too much, and names the smallest repair. Use when shared memory across coding sessions misbehaves or its charges look high. Not for an agent's own memory or instruction files, general debugging, database tuning or searching documents.
license: MIT
---

# Diagnose GroveMemory

1. Run `grovememory setup --check`. If a line fails, repair that first.
2. Match the symptom, then follow its section in [reference.md](reference.md).

| Symptom | Find out |
| --- | --- |
| Forgot a decision | Was it captured, judged and delivered? The first step that is missing is the fault |
| Gave a wrong answer | Was it replaced, in another project, or only a session's note? |
| Sends nothing | Is the session connected, the service running and the hook called? |
| Costs too much | Which of reading, judging and prompt lookups grew? |

3. Report the step that failed, the evidence and the smallest repair. After the repair, check that it works.

## Codex sandbox

Connected sessions can read a local record with `what_holds` and `statement_history`. When writes or network access are blocked, `search_memory`, `add_note`, server calls and `grovememory connect on` or `off` need approval outside the sandbox. Run `grovememory setup --check` to check the rule and hook trust. Have the person review untrusted hooks in Codex.

The person can answer yes in `grovememory setup` (default no) to allow commands starting with `grovememory session` outside the sandbox without asking each time. This excludes `connect` and commands prefixed with `GROVEMEMORY_CONFIG_DIR=…` for moved settings.

## Rules

- Get the person's yes before you change a setting, restart the service or cause spending.
- Report counts, times, ids and error kinds. NEVER print keys or raw log lines, or copy messages into files or issues. Quote a decision only to the person, when the problem is that decision.
- NEVER edit or delete files of the record.

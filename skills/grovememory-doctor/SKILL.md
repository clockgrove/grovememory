---
name: grovememory-doctor
description: Diagnose GroveMemory failures or high charges. Use when shared session memory forgot a decision, recalled something wrong, sends no updates, or costs too much. Skip general debugging, database tuning and searches in documents.
license: MIT
---

# Diagnose GroveMemory

Start with `grovememory setup --check` and the [event checks](reference.md). Check the affected session and UTC interval. Report the failed step, evidence and smallest repair, then verify recovery.

- Forgot something? Trace capture, judgement and delivery separately.
- Wrong answer? Check scope, replacements and whose words they were.
- Nothing arrives? Check connection, switches, feeder and hook.
- Too expensive? Separate feeder steps from paid prompt lookups.

Keep diagnostics local. Give counts and error kinds. Never dump private text, credentials, raw logs or full tool answers. Get approval before changing settings or spending money.

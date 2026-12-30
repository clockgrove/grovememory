---
name: grovememory-setup
description: Installs, updates or removes GroveMemory, and connects or disconnects a Claude Code, Codex or GitHub Copilot CLI session from the shared memory. Use for first-time setup, when a session should start or stop hearing decisions from other sessions, and for upgrades or removal. When something is broken, use grovememory-doctor. Not for project notes files or database setup.
license: MIT
compatibility: Node.js 26 or later, on macOS or Linux
---

# Set up GroveMemory

| To | Run |
| --- | --- |
| Install or update | `npm install -g @clockgrove/grovememory`, then have the person run `grovememory setup` in their terminal |
| Check | `grovememory setup --check` |
| Connect this session | `grovememory connect on` |
| Disconnect this session | `grovememory connect off` |
| List connected sessions | `grovememory connect` |
| Remove, and keep the memory | `grovememory uninstall` |

Read [reference.md](reference.md) for the steps before you install, update or remove.

## Codex sandbox

Connected sessions can read a local record with `what_holds` and `statement_history`. When writes or network access are blocked, `search_memory`, `add_note`, server calls and `grovememory connect on` or `off` need approval outside the sandbox. Setup shows the exact rule first. Check the rule and hook trust with `grovememory setup --check`. Uninstall removes the rule.

The person can answer yes in `grovememory setup` (default no) to allow commands starting with `grovememory session` outside the sandbox without asking each time. This excludes `connect` and commands prefixed with `GROVEMEMORY_CONFIG_DIR=…` for moved settings.

## Rules

- NEVER run `grovememory setup` yourself. It asks questions and needs the person's own terminal. `grovememory setup --check` is yours to run.
- NEVER ask for a key in the chat, and never read or print one. The person types it at the hidden prompt.
- The person chooses how far back to read and the daily spending limit. Do not choose for them.
- Connect only the session they asked for.
- NEVER add `--delete-record`, and never run `grovememory take-down`, unless the person asks to erase that data.

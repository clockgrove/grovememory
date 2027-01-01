---
name: grovememory-setup
description: Installs, updates or removes GroveMemory, and connects or disconnects a Claude Code, Codex or GitHub Copilot CLI session from the shared memory. Use for first-time setup, when a session should start or stop hearing decisions from other sessions, and for upgrades or removal. When something is broken, use grovememory-doctor. Not for project notes files or database setup.
license: MIT
compatibility: Node.js 26 or later, on macOS or Linux
---

# Set up GroveMemory

| To | Run |
| --- | --- |
| Install or update | `npm install -g @clockgrove/grovememory`, then have the person run `grovememory setup` in their terminal. Search works offline. Decisions and deployment fetch their own packages when chosen |
| Search only | Have the person choose `search` or use `grovememory setup --search-only`. No model key or GitHub sign-in is needed. |
| Check | `grovememory setup --check` |
| Connect this session | `grovememory connect on` |
| Disconnect this session | `grovememory connect off` |
| List connected sessions | `grovememory connect` |
| Remove, and keep the memory | `grovememory uninstall` |

For frequent searches through long histories, setup offers better `past_find` ordering on a graphics card. The default is yes even without a terminal. Linux downloads NVIDIA files (713 MB) and a model (300 MB), Apple silicon a model (600 MB). Allow another 350 MB for GroveIndex if missing. Scoring stays on this computer. Use `--no-rerank` for offline setup, `grovememory rerank on` to enable later or `grovememory rerank off --remove` to disable and remove the files.

Read [reference.md](reference.md) for the steps before you install, update or remove.

## In Codex's sandbox

`grovememory connect on` and `off` need approval to run outside the sandbox. When enabling decisions, setup also offers the person a rule that lets `grovememory session` commands run outside it without asking each time. The default is no, and the choice is theirs.

## Rules

- NEVER run `grovememory setup` yourself. Leave the choice to the person. Enabling decisions needs their own terminal. `grovememory setup --check` is yours to run.
- On an installation with decisions, choosing `search` or passing `--search-only` turns decisions off without asking. Warn the person first. The record stays, but the start date and daily limit are forgotten.
- NEVER ask for a key in the chat, and never read or print one. The person types it at the hidden prompt.
- The person chooses how far back to read and the daily spending limit. Do not choose for them.
- Connect only the session they asked for.
- NEVER add `--delete-record`, and never run `grovememory take-down`, unless the person asks to erase that data.

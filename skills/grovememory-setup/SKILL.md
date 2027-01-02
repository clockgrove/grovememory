---
name: grovememory-setup
description: Installs, updates or removes GroveMemory, and connects or disconnects a Claude Code, Codex, GitHub Copilot CLI or Antigravity CLI session from the shared memory. Use for first-time setup, when a session should start or stop hearing decisions from other sessions, and for upgrades or removal. When something is broken, use grovememory-doctor. Not for project notes files or database setup.
license: MIT
compatibility: Node.js 26 or later, on macOS or Linux
---

# Set up GroveMemory

T3 Code needs no extra setup for Claude Code, Codex or Antigravity CLI. With decisions and automatic connections on, the first confirmed prompt from the person connects that agent's session.

OpenCode has search only. Setup adds a local instructions file. Start a fresh session after setup. Skip connection and decision steps for OpenCode.

Pi has search only. Setup adds a Pi extension that teaches new sessions to search. Reopen Pi after setup.

Pi Roam has search only. Setup adds instructions to `~/.config/pi/AGENTS.md` without hooks. Start a new Pi Roam session to read them.

Run setup from a terminal. Setup installs the local `grovememory` MCP server and offers four optional rules for past session searches without prompts (default no). It installs `SessionStart` and `PreInvocation` hooks for Antigravity CLI (`agy`). Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as the person's own words.

| To | Run |
| --- | --- |
| Install or update | `npm install -g @clockgrove/grovememory`, then follow the search-only step below or have the person run `grovememory setup` in their terminal. Search works offline. Decisions and deployment fetch their own packages when chosen |
| Search only | If the person asked for search only, explain the downloads below first, then run `grovememory setup --search-only` yourself. No model key or GitHub sign-in is needed. |
| Check | `grovememory setup --check` |
| Connect this session | `grovememory connect on` |
| Disconnect this session | `grovememory connect off` |
| Show the default and manual switches | `grovememory connect` |
| Remove, and keep the memory | `grovememory uninstall` |

Before running search-only setup, tell the person that setup offers better `past_find` ordering on a graphics card. The default is yes even without a terminal. Linux downloads NVIDIA files (713 MB) and a model (300 MB), Apple silicon a model (600 MB). Allow another 350 MB for GroveIndex if missing. Scoring stays on this computer. Use `--no-rerank` for offline setup, `grovememory rerank on` to enable later or `grovememory rerank off --remove` to disable and remove the files.

Read [reference.md](reference.md) for the steps before you install, update or remove.

## In Codex's sandbox

`grovememory connect on` and `off` need approval to run outside the sandbox. When enabling decisions, setup also offers the person a rule that lets `grovememory session` commands run outside it without asking each time. The default is no, and the choice is theirs.

## Rules

- Leave interactive setup and enabling decisions to the person in their terminal. `grovememory setup --check` is yours to run.
- If decisions are on, setup asks for confirmation in a terminal. Without one, `--search-only` fails without changes. Stop and explain. Never confirm or add `--turn-off-decisions` just because the person asked for search only. The record stays, but the start date and daily limit are forgotten.
- NEVER ask for a key in the chat, and never read or print one. The person types it at the hidden prompt.
- The person chooses how far back to read and the daily spending limit. Do not choose for them.
- Search only connects automatically, and past tools work even without a session id. With decisions, setup asks whether new sessions connect automatically (default yes). Explain that connected sessions hear what the person types in others. Only interactive sessions connect automatically once the log confirms it. Connect by hand only when asked.
- NEVER add `--delete-record`, and never run `grovememory take-down`, unless the person asks to erase that data.

---
name: grovememory-setup
description: Install or update the GroveMemory CLI, run local setup, connect or disconnect a Claude Code, Codex or GitHub Copilot CLI session from shared memory, or remove GroveMemory. Use for first use or changing participation. For a malfunction use grovememory-doctor. Skip project notes files and database setup.
license: MIT
compatibility: Node.js 26 or later
---

# Set up GroveMemory

Read the [installation steps](reference.md) for the requested operation. Keep the person in control of credentials, spending, and which sessions participate.

- Install with `npm install -g @clockgrove/grovememory`. Run `grovememory setup` with the person at the terminal, then `grovememory setup --check`.
- In the requested session’s shell use `grovememory connect on` or `grovememory connect off`. Never connect every session by default.
- To update, repeat the npm install command and repeat setup. To remove the service and managed hooks while retaining the record, use `grovememory uninstall`.

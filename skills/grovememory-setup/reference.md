# Local installation

Installation takes a few minutes and about 1.6 GB on disk. You can ignore npm’s notice about install scripts that did not run. GroveMemory works without them. On minimal Debian or Ubuntu systems, Node 26 needs `libatomic1`. Install it with `sudo apt install libatomic1`.

1. Check Node 26 or later, Git, signed-in GitHub CLI, local Claude Code, Codex or GitHub Copilot CLI logs and an AI Gateway or OpenRouter key. Have the person enter the key at the hidden prompt. Never request it in chat.
2. Run `npm install -g @clockgrove/grovememory` and check `grovememory --help` on the session PATH.
3. If logs are missing, start the installed agent with `claude`, `codex` or `copilot`. Run `grovememory setup` in a terminal. Let the person choose how far back to read and the daily spending limit. Setup downloads about 260 MB of search models, installs hooks and starts the feeder. In Codex have the person review and trust the hooks. Verify with `grovememory setup --check`. Cloudflare deployment is separate and optional.
4. Run `grovememory connect on` in the intended session’s shell (when typing it yourself in Claude Code use `! grovememory connect on`, in Codex or Copilot ask the agent to run the shell command). Follow the printed tool commands. No MCP registration or hook edits are needed. Use the same settings folder throughout if customized.

Use `grovememory connect` to check participation privately. For another session, append its explicit id from /status to `grovememory connect on` or `grovememory connect off`. Disconnecting stops delivery and tool access. It does not erase history or stop the feeder.

For upgrades repeat the npm install command, rerun setup to refresh the service and hooks, then verify as above. Update the plugin separately through the current agent’s plugin manager.

For removal disconnect first, disable the plugin in the agent’s plugin manager and run `grovememory uninstall`. Manual hooks, settings, credentials, logs, the record and any server remain. Uninstall lists retained data folders with sizes and optional removal commands. If requested, remove the plugin in the agent’s plugin manager and the executable with `npm uninstall --global @clockgrove/grovememory`. Do not add deletion flags or tear down a server for a normal uninstall.

# Steps

OpenCode has search only. Setup adds a local instructions file. Start a fresh session after setup. Skip connection and decision steps for OpenCode.

## Install

1. Check: Node.js 26 or later, Git and session logs of Claude Code, Codex, GitHub Copilot CLI, Antigravity CLI, OpenCode, Pi or Pi Roam (all three search only). If there are no logs, have the person start the agent once with `claude`, `codex`, `copilot`, `agy`, `opencode`, `pi` or `pi-roam`.
2. Offer search only, which uses no hosted models (`search`, or `grovememory setup --search-only` without a terminal). It configures agents and installs a local history service without a key, GitHub sign-in or spending questions. Skip optional graphics-card downloads with `--no-rerank`. In a connected session use `past_find`. For search with decisions (`decisions`), also check `gh auth status` and explain that it takes a few minutes and about 1.6 GB on disk, and needs a funded Vercel AI Gateway or OpenRouter key. It reads decision sources from every project on the computer, sends what they type to hosted models after known secrets are taken out, and costs about $4.27 for every 1,000 messages. It installs a background service and adds hooks to agents that support decisions.
3. Run `npm install -g @clockgrove/grovememory`. This includes everything for offline search. You can ignore npm's notice about install scripts. GroveMemory works without them. Choosing decisions fetches GroveIndex and its dependencies before the key prompt, then the search models after the spending questions.
4. For a search-only request, explain the optional downloads first and run `grovememory setup --search-only`. Otherwise have the person run `grovememory setup` in a terminal. To turn decisions on later, repeat setup and choose `decisions`. It keeps local history and prices the remaining logs as on first installation. In Codex setup, leave the optional session rule to the person.
5. Have the person quit and reopen every agent that was open during setup, this one too. Until then its sessions hear nothing.
6. Run `grovememory setup --check`. In Codex, run it outside the sandbox. Fix reported problems and check again. The optional Codex rule can stay absent.

For Pi, setup installs `extensions/grovememory.ts` under `PI_CODING_AGENT_DIR` (default `~/.pi/agent`). Try `grovememory session past_find blue gate` in the new session.

On minimal Debian or Ubuntu systems, Node 26 needs `libatomic1`: `sudo apt install libatomic1`.

The web app on Cloudflare is separate and optional. The first `grovememory deploy` downloads its own tools (about 1.3 GB on disk). Do not offer it as a missing step.

## Connect a session

For a manual connection, run `grovememory connect on` in the shell of the session that should hear the memory.

- **Claude Code:** the person can type `! grovememory connect on` themselves.
- **Codex:** the person must first review and trust the GroveMemory hooks.
- **GitHub Copilot CLI:** with decisions on, the next prompt gets what holds.
- **Antigravity CLI:** reopen it after setup and call the MCP tool `past_find` with `{"query":"blue gate"}`. The app and IDE share `~/.gemini/config/mcp_config.json`. Setup asks before adding the four history rules to `~/.gemini/antigravity-cli/settings.json`. Uninstall removes only managed entries. With decisions on, a connected session gets what holds before its first model call. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as the person's own words.

For another session, add its id from `/status`: `grovememory connect on <id>`. `grovememory connect` shows the default and lists sessions switched on or off manually. Disconnecting stops updates and tool access. It erases nothing.

Do not register an MCP server or edit hooks for a connected session. Setup has done that.

## Update

Run `npm install -g @clockgrove/grovememory`, follow step 4 above, then check. Setup fetches the new release's decisions packages if selected. The old decisions service uses its own copy until then. If a download fails, repeat the command. Update the plugin in the agent's own plugin manager.

## Remove

1. If the settings folder (by default `~/.grovememory/settings`) has a file named `server`, the web app is on Cloudflare and goes on costing money. Tell the person that `grovememory take-down` removes it and must run before step 4. Run it only if they ask.
2. Run `grovememory uninstall`. It removes the service, the managed hooks, the OpenCode guide and reference, the Pi extension, the Pi Roam instruction block and the optional Codex rule. The memory, settings, keys and any server stay, and it lists each folder with the command that deletes it.
3. Remove the plugin and its marketplace with the commands that step 2 prints. Open agents keep their hooks until the person quits them.
4. Run `npm uninstall -g @clockgrove/grovememory`.

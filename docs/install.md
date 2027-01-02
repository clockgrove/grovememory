# Install, update and remove

## What you need

- **macOS or Linux**, with [Node.js](https://nodejs.org/) 26 or later and npm. GroveMemory runs in the background through launchd or a systemd user service. On Linux, setup turns on lingering for your user, so that the service goes on after you log out. If it isn't allowed to, it prints the `sudo` command to run. On minimal Debian or Ubuntu systems, install the library Node 26 needs with `sudo apt install libatomic1`.
- **[Git](https://git-scm.com/downloads)**. For decisions, also install the **[GitHub CLI](https://cli.github.com/)**, signed in with `gh auth login`. GroveMemory uses it to see what was merged or closed.
- **At least one agent:** [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://developers.openai.com/codex/cli/), [GitHub Copilot CLI](https://docs.github.com/copilot/how-tos/copilot-cli), Antigravity CLI (`agy`), [OpenCode](#opencode) (search only), [Pi](#pi) (search only) or [Pi Roam](#pi-roam) (search only). Start it once, so that it has a session log.

## Additional requirements for decisions

- **A model key** with credit for [Vercel AI Gateway](https://vercel.com/ai-gateway) or [OpenRouter](https://openrouter.ai/).
- **About 1.6 GB on disk.** Allow a few minutes for the first setup. This estimate includes the local search models and room to start indexing decisions.

## Install

```sh
npm install -g @clockgrove/grovememory
grovememory setup
```

The global package includes everything for local session search. For offline setup use `grovememory setup --search-only --no-rerank`. You can ignore npm's notice about install scripts. GroveMemory works without them.

Choose **search only** by typing `search`. For the same installation without a terminal run `grovememory setup --search-only`. It configures your agents and runs a service that indexes [past sessions](privacy.md#local-session-history) on this computer. The service makes no network requests. Search uses no hosted models, so there is nothing to pay for. It needs no GitHub sign-in, model key, model download, start date or spending limit.

On Apple silicon or Linux with an NVIDIA card, both modes offer [better ordering](search.md#better-ordering-for-past_find) for `past_find`. The optional downloads default to yes even without a terminal. Decline or pass `--no-rerank` to skip them. You can run `grovememory rerank on` later.

To enable decisions now or later, run `grovememory setup` and type `decisions`. Before asking for a key, setup fetches GroveIndex and its dependencies (about 1 GB on disk). The graphics-card files are a separate choice. This keeps the local search store. Decisions start from the agent logs still on disk, so an entry you can find in local history may no longer be available for decisions. On first enabling decisions, setup asks for the following settings.

1. **Your model key**, at a hidden prompt.
2. **How far back to read.** Choose **now** to skip old messages. For older ones it shows the price first.
3. **The most it may spend in a day.** Reading stops at that limit and goes on the next day.

Then it downloads the search models (about 260 MB), configures your agents, adds hooks to those that support decisions and starts the background service. For Codex, it also offers to [allow session tools outside the sandbox](hook.md) without asking each time. The default is no.

Quit and reopen every agent that was open during setup. It picks up the hooks or extension when it starts, and until then its sessions hear nothing.

In Antigravity CLI, ask it to use the MCP tool `past_find` with the query `blue gate`. In other agents try `grovememory session past_find blue gate` with words from an earlier message. Results appear as the service reads the logs.

`grovememory setup --check` checks the mode you installed. If Codex runs it, let it run outside the sandbox. Run `grovememory setup` again to repair it, or after you add an agent.

## OpenCode

OpenCode has search only, even when decisions are on for other agents. Setup looks for the data or configuration folder or the `opencode` command. It adds a local Markdown file to `instructions` in `~/.config/opencode/`. Setup extends the list in `opencode.jsonc` or, if absent there, in `opencode.json`. If neither defines a list, setup uses an existing `opencode.jsonc` or defaults to `opencode.json`. It respects `XDG_CONFIG_HOME`. Opening a session reads the file locally, with no plugin, package installation or network call.

Start a new session and try `grovememory session past_find blue gate --harness opencode`. Run `grovememory setup --check` to check the instructions and the [database](logs.md#opencode). Uninstall removes the managed reference and the unchanged guide. It preserves other settings, instructions and comments.

## Pi

Pi has **search only**. Setup looks for the `pi` command, agent directory or sessions folder. It installs `extensions/grovememory.ts` in Pi's agent directory (default `~/.pi/agent`). It leaves your settings alone. Start a new Pi session with extensions enabled so the model gets search instructions. Pi supplies `PI_SESSION_ID` to shell commands. If a decision agent also supplies its session variable, that agent takes precedence.

With decisions enabled for other agents, use `! grovememory connect on` to connect a Pi session for search. Run `grovememory setup --check` to check the extension and report unsupported Pi session files. `grovememory uninstall` removes the extension if unchanged. Setup refreshes an unchanged extension when instructions or settings paths change. Setup and uninstall leave edited files at that path alone. See [Pi logs](logs.md#pi) for custom session folders and how unattended runs appear.

## T3 Code

Use the usual setup for Claude Code, Codex or Antigravity CLI. GroveMemory looks for `~/.t3/userdata/statev2.sqlite` on this computer. If set, `T3CODE_HOME` replaces `~/.t3`. Run `grovememory setup --check` to see whether the database is missing, locked, damaged or in an unfamiliar format. A missing database is normal if you don't use T3 Code. [How messages are identified](logs.md#t3-code)

## Antigravity CLI

Run setup in your terminal. Antigravity's sandbox can hide both the command and the history. Setup adds the local `grovememory` stdio server to [Antigravity's global MCP settings](https://antigravity.google/docs/mcp/) in `~/.gemini/config/mcp_config.json`. The app and IDE can see the same server and hooks. Only CLI transcripts get hook messages.

If another server already has the name `grovememory`, setup warns and skips Antigravity while installing the other agents and feeder. Move that entry to another name and rerun setup. After changing between search only and decisions, restart your agents to reload the tool list and instructions.

Setup shows the missing rules and asks once whether to add them to `permissions.allow` in `~/.gemini/antigravity-cli/settings.json`. These rules apply to the CLI. The default is no. Without a prompt setup adds none. They allow only these calls without confirmation.

```text
mcp(grovememory/past_find)
mcp(grovememory/past_grep)
mcp(grovememory/past_read)
mcp(grovememory/past_typed)
```

Other calls, including `add_note`, get no such rule. `grovememory setup --check` checks the hooks and server and counts the optional rules. Rerun setup to repair a missing server or an old start command. Uninstall removes the managed server and hooks and only rules setup added. See [session switches](tools.md#connected-sessions) for the limits when the server gets no conversation ID.

## Pi Roam

Pi Roam has search only. If it is your only agent, run `grovememory setup --search-only`. Decisions require logs from another supported agent. Setup finds local Pis and adds a marked block to `~/.config/pi/AGENTS.md`. If the file is a symbolic link, setup updates its target. The commands include your custom settings directory if you use one. Start a new session to read it. There are no Pi Roam hooks, decision capture or automatic updates.

In Pi Roam's shell, run `GROVEMEMORY_PI_ROAM=1 grovememory session past_find blue gate --harness pi-roam`. The four past tools work without a session id even with decisions on.

Run `grovememory setup --check` to check the instructions. If Pi Roam ignores the file, check that the group cannot write it. Rerun setup to restore missing instructions. Uninstall removes only the managed block from your file.

## Connect sessions

**Search only** connects sessions automatically. The four [past session tools](tools.md#past-sessions) also work in a shell without a session id, including your own terminal.

**With decisions**, setup asks whether to connect new sessions automatically (default yes). Connected sessions hear what you type in others. Run setup again to change your answer. Until you answer, only sessions connected by hand and their copies are connected. Neither an update to the package nor `grovememory setup --check` chooses for you.

Automatic connection with decisions waits until the log shows an interactive session. For unattended runs (`agy -p`, `claude -p`, `codex exec`, `copilot -p`) or if you chose no, connect by hand when needed.

`grovememory connect` shows the default and lists sessions you switched on or off by hand. `grovememory connect off` disconnects the current session and its copies unless a copy has its own setting. To connect a session, run `grovememory connect on` in its shell.

- **Claude Code:** type `! grovememory connect on`.
- **Codex:** review and trust the GroveMemory hooks first, then ask Codex to run the command.
- **GitHub Copilot CLI:** ask Copilot to run the command. With decisions on, the next prompt gets what holds.
- **Antigravity CLI:** from your terminal use `grovememory connect on <conversation-id>`. Setup adds [session and model call hooks](hook.md) in `~/.gemini/config/hooks.json`. The app and IDE share that file. Only the CLI is supported. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as your own words.

[Telling a running session](hook.md) says what a session hears and when.

## Update

```sh
npm install -g @clockgrove/grovememory
grovememory setup
```

Setup asks for the mode again, so give the one you have. If decisions are on, setup asks for confirmation before switching to search only. Without a terminal, `grovememory setup --search-only` then exits with an error and changes nothing. Use `grovememory setup --search-only --turn-off-decisions` only if you intend to disable decisions. The record stays, but setup forgets the start date and daily limit.

The decisions service keeps its own copy of the program until setup switches it to the new release. Setup and [deployment](deploy.md) use separate folders under `~/.grovememory/parts` for each release. npm checks the locked packages against their hashes. If a download fails, repeat the command. Until the new decisions packages are available, local commands use the index code from the last successful decisions setup. `grovememory setup --check` lists other release folders for decisions and deployment. After setup switches the service and any older commands finish, you can remove the unused folders it lists.

Update the plugin in your agent's plugin manager. If you added the [web app](web-app.md#update-it), update it too.

## Remove

If you added the optional web app, [remove it](web-app.md#remove-it) first: Cloudflare goes on charging for it until you do.

1. **The service, hooks, Pi extension, OpenCode and Pi Roam instructions and optional Codex rule:** `grovememory uninstall`. Your memory stays on the computer. To erase it too, add `--delete-record`.
2. **The plugin,** and the marketplace it came from:
   - Claude Code: `/plugin uninstall grovememory@grovememory`, then `/plugin marketplace remove grovememory`
   - Codex: `codex plugin remove grovememory@grovememory`, then `codex plugin marketplace remove grovememory`
   - Copilot CLI: `copilot plugin uninstall grovememory`, then `copilot plugin marketplace remove grovememory`
3. **The program:** `npm uninstall -g @clockgrove/grovememory`.

Step 1 leaves the optional packages in `~/.grovememory/parts`. It lists each folder that is left, with its size and the command that removes it. Remove the plugin before you delete the settings folder. Agents that are open keep their hooks until you quit them. Your agents' own logs are never touched.

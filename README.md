<img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/logo.png" alt="GroveMemory logo: an elephant with leaves for ears" width="120">

# GroveMemory

[![npm](https://img.shields.io/npm/v/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![CI](https://github.com/clockgrove/grovememory/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/grovememory/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**One memory of what you decided, shared by all your coding agents.**

You tell one session to hold the release. An hour later another one is about to publish, and it already knows. GroveMemory picks up decisions from what you type, notices when you change your mind, and tells your other sessions.

- **Nothing to write down.** It learns from the conversations you already have in Claude Code, Codex and GitHub Copilot CLI.
- **It knows what holds now.** A new decision replaces the old one. Ask what the rule was last week, and it can still tell you.
- **Every answer has a source.** Each decision keeps your exact words, when you said them and where.
- **It's yours.** The memory is a folder of Markdown files on your computer.

## See it work

In one session, you type:

```text
Hold off on publishing until I've checked the prices.
```

In another connected session, this time in Codex, you ask:

```text
Can we ship 2.0 today?
```

That agent already has the hold, in your words. It can tell you what is in the way, and ask whether you have checked the prices. Say "prices are fine, go ahead" in either one, and the hold is over for all of them.

## Quick start

You need [Node.js](https://nodejs.org/) 26 on macOS or Linux, Git and at least one of the agents below. [Full requirements](docs/install.md)

```sh
npm install -g @clockgrove/grovememory
grovememory setup
```

The global package includes everything for offline search. Choose **search only** for free, local search of past sessions. You can also run `grovememory setup --search-only` without a terminal. Both modes add hooks and start a background service.

For **search with decisions**, sign in with the [GitHub CLI](https://cli.github.com/) and have a funded Vercel AI Gateway or OpenRouter key ready. Setup first fetches GroveIndex and its dependencies (about 1 GB on disk). It asks for your key, how far back to read and the most it may spend in a day. Then it downloads the search models. You can turn decisions on later by running `grovememory setup` again. For Codex, it offers to [allow session tools outside the sandbox](docs/hook.md) without asking each time. The default is no. `grovememory uninstall` removes the hooks, service and optional rule.

Quit and reopen any agent that was open during setup. Then connect the sessions that should share the memory:

| Agent | Connect a session |
| --- | --- |
| Claude Code | Type `! grovememory connect on` |
| Codex | Trust the GroveMemory hooks when Codex asks, then ask it to run `grovememory connect on` |
| GitHub Copilot CLI | Ask it to run `grovememory connect on` |
| Any other MCP client | Add `grovememory stdio` as an [MCP server](docs/tools.md#direct-mcp-access). The client can ask and search, but gets no news by itself, and nothing is learned from what you type there |

For search only, ask the session to find a phrase from an earlier conversation with `past_find`. With decisions on, ask any connected session: "What did I decide about publishing?"

## How it works

1. **It reads** what you type to your agents, and takes out known secrets and names on the way.
2. **It finds decisions**, links each to your words, and looks for later ones that change it. Merged pull requests and closed issues in your repositories count as evidence too.
3. **It tells** each connected session what holds when it starts, and what is new as you work.

An agent can add a note, but it can't change a decision.

## How well it remembers

[MEME](https://github.com/seokwonjung-jay/MEME-public) is a public benchmark of what an AI remembers when facts change. We ran it on 80 conversations that played no part in building GroveMemory, and the same model answered for every system:

| What the model gets | Score, of 1.00 |
| --- | --- |
| **GroveMemory** | **0.71** |
| The full conversation | 0.54 |
| A notes file that an agent keeps | 0.50 |
| Search by meaning | 0.45 |

GroveMemory used a sixth of the full conversation's text. It isn't first in every task: the full conversation is better at combining facts. [Every task and how it was run](docs/benchmark.md)

## What to know first

- **It reads every project.** Your agents' logs on this computer are read for all projects. Connecting a session decides who is told, not what is read.
- **With decisions on, hosted models see your messages**, after known secrets are removed. They are paid for with your gateway key, not with your agent's subscription. Search runs on your computer. A private detail can slip through. [What leaves your computer](docs/privacy.md)
- **It costs about $4 for every 1,000 messages you type.** You set a daily limit, and reading stops there. [Costs](docs/costs.md)
- **It can be wrong.** A model can miss a decision or keep an old one, so check the source before something you can't undo. [Correct a decision](docs/corrections.md)

## When to use something else

- **A rule that never changes**, such as a build command, belongs in `CLAUDE.md` or `AGENTS.md`, where your team can review it.
- **Memory for the users of your own app** is what [Mem0](https://github.com/mem0ai/mem0), [Hindsight](https://github.com/vectorize-io/hindsight) and [Supermemory](https://github.com/supermemoryai/supermemory) are made for.
- **What an agent learned about your code** is what your agent's own memory keeps.

GroveMemory is for what *you* decided, across all your sessions, and for knowing when it stopped being true.

## Add the web app

GroveMemory needs no server. If you also want your memory on your phone, there is an optional web app: swipe through decisions that need a second look, search the rest, and see how much the memory helps.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/today-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/today-light.png" width="250" alt="Today asks whether the hold on publishing Harbor is still true, with the words it came from"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/decisions-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/decisions-light.png" width="250" alt="Decisions lists what is in force, with project and date"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/score-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/score-light.png" width="250" alt="Score shows 77 out of 100 and the four parts that make it up"></picture>

You install it separately, in your own Cloudflare account. The first `grovememory deploy` for each release fetches the deployment tools (about 1.3 GB on disk). [The web app](docs/web-app.md) covers what it does, what it costs and how to set it up.

## Documentation

| To | Read |
| --- | --- |
| Install, update or remove it | [Install](docs/install.md) |
| Connect sessions and choose what they hear | [Telling a session](docs/hook.md) |
| Ask from an agent or an MCP client | [Tools](docs/tools.md) |
| Correct a decision | [Corrections](docs/corrections.md) |
| See what leaves your computer | [Privacy](docs/privacy.md) |
| See what it costs | [Costs](docs/costs.md) |
| Add the optional web app | [The web app](docs/web-app.md) |

[Every page](docs/README.md)

## Agent skills

The optional plugin brings three skills, so you can also just ask:

- **[grovememory](skills/grovememory/SKILL.md)** checks what you decided, where and when you said it, and what you typed or ran in past coding sessions.
- **[grovememory-setup](skills/grovememory-setup/SKILL.md)** installs, connects, updates and removes.
- **[grovememory-doctor](skills/grovememory-doctor/SKILL.md)** finds out why something was forgotten, wrong, silent or expensive.

Install the plugin for the agents you use:

| Agent | Commands |
| --- | --- |
| Claude Code, in a session | `/plugin marketplace add clockgrove/grovememory`<br>`/plugin install grovememory@grovememory` |
| Codex, in a shell | `codex plugin marketplace add clockgrove/grovememory`<br>`codex plugin add grovememory@grovememory` |
| Copilot CLI, in a shell | `copilot plugin marketplace add clockgrove/grovememory`<br>`copilot plugin install grovememory@grovememory` |

## Built on

[GroveIndex](https://github.com/clockgrove/groveindex) searches the memory on your computer. The [AI SDK](https://ai-sdk.dev/) calls the models, and the [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) serves the tools.

## Get help

Run `grovememory setup --check`, or [open an issue](https://github.com/clockgrove/grovememory/issues) with invented examples in place of your own messages. Report a vulnerability as [SECURITY.md](SECURITY.md) describes. To contribute, read [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)

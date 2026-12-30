<img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/logo.png" alt="GroveMemory logo: an elephant with leaves for ears" width="120">

# GroveMemory

[![npm](https://img.shields.io/npm/v/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![CI](https://github.com/clockgrove/grovememory/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/grovememory/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**GroveMemory gives your coding agents one memory of what you decided, and of when you changed your mind.**

Tell one session "Hold off publishing till I've looked at the prices." Another session preparing the release sees the hold, can quote your words and knows whether you've lifted it. Nobody has to write it down, and you can still ask what the rule was yesterday.

- **It learns from how you already work.** Decisions come from what you type to your agents, with your exact words kept beside each one.
- **It keeps up when you change your mind.** A new decision replaces the old one, and the history stays.
- **It speaks up by itself.** Connected sessions get what holds at the start and changes as they work.
- **It stays yours.** The record is Markdown files on your computer.

## Review it anywhere

The optional web app runs in your own Cloudflare account, on a phone or a computer. Confirm, correct or retire a decision, search everything in force and see how much the memory helps.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/today-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/today-light.png" width="250" alt="Today asks whether the hold on publishing Harbor is still true, with the words it came from"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/decisions-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/decisions-light.png" width="250" alt="Decisions lists what is in force, with project and date"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/score-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/score-light.png" width="250" alt="Score shows 77 out of 100 and the four parts that make it up"></picture>

## Works with

| Agent | Learns your decisions | Tells sessions by itself | Answers when asked |
| --- | --- | --- | --- |
| Claude Code | Yes | Yes, with the [plugin](docs/hook.md) | Yes |
| Codex | Yes | Yes, with the [managed hook](docs/hook.md) | Yes |
| GitHub Copilot CLI | Yes | Yes, from the first prompt with the [managed hook](docs/hook.md) | Yes |
| Any MCP client | | | Yes, over [stdio](docs/tools.md#direct-mcp-access) or [HTTP](docs/server.md) |

## How well it remembers

[MEME](https://github.com/seokwonjung-jay/MEME-public) is a public benchmark of what an AI remembers when facts change. On 80 of its conversations that were never used to build GroveMemory, with the same model answering:

| What the model is given | Score, of 1.00 | Text for each question |
| --- | --- | --- |
| **GroveMemory** | **0.71** | 5,300 tokens |
| The full conversation | 0.54 | 33,300 tokens |
| A notes file that an agent keeps | 0.50 | 41 tokens |
| Search by meaning | 0.45 | 5,800 tokens |

It is not first at everything. The full conversation is better at combining facts and listing history, and no system is good at noticing that an old fact may no longer be true. [All six tasks, how it was run and its limits](docs/benchmark.md).

## Quick start

You need [Node.js 26, Claude Code, Codex or GitHub Copilot CLI, the GitHub CLI and a model key](#requirements). Install the CLI and run the guided setup in a terminal.

```sh
npm install -g @clockgrove/grovememory
grovememory setup
```

Enter your provider key at the hidden prompt. Choose **now** to skip old messages, or preview the cost of importing history. Set a daily spending limit. Setup also shows the $0.50 daily allowance for judging. Setup downloads the search models, installs the hook and starts the background service.

In **GitHub Copilot CLI**, ask Copilot to run `grovememory connect on` in its shell. The next prompt gets what holds. For the optional [skills](#agent-skills), run `copilot plugin install clockgrove/grovememory` in a terminal.

In **Codex**, review and trust the GroveMemory hooks when prompted. Ask Codex to run `grovememory connect on` in its session shell. For the optional [skills](#agent-skills), run `codex plugin marketplace add clockgrove/grovememory` in a terminal, then install GroveMemory from the plugin directory.

In **Claude Code**, install the [plugin](https://code.claude.com/docs/en/plugins/install) and connect the session that should hear updates. Run each line separately.

```text
/plugin marketplace add clockgrove/grovememory
/plugin install grovememory@grovememory
/reload-plugins
! grovememory connect on
```

In another project session, connect the same way for that agent. Ask "What did I decide about publishing?" Add the [server](docs/deploy.md) whenever you want the web app, a daily digest or tools on another computer.

**Good to know**

- GroveMemory reads the Claude Code, Codex and Copilot logs of **all projects on the computer**. Connecting a session decides who hears updates, not what is read.
- [Hosted models see your text](#what-stays-private) after known secrets are removed, and private details can slip through.
- Reading costs about [**$4.27 per 1,000 new messages**](#what-it-costs). The server is optional and adds about $61 to $166 a month.
- One server serves one computer.

## Remove

1. If you have a [server](docs/deploy.md#taking-it-all-down), run `grovememory take-down` before removing the local tools. Type the record bucket's name only to erase its contents. Revoke the index bucket token as directed. If you added the shared MCP tools, run `claude mcp remove --scope user grovememory`. To **keep reading locally**, unset `GROVEMEMORY_SERVER`, run `grovememory setup` and stop here.
2. Run `grovememory uninstall`. Add `--delete-record` only to erase local items and [their copies](docs/reading.md#by-itself). Resolve any service removal error before continuing.
3. Remove any installed plugin with `copilot plugin uninstall grovememory` in Copilot CLI, in Codex’s plugin directory or with `/plugin uninstall grovememory@grovememory` in Claude Code, then in the shell run `npm uninstall --global @clockgrove/grovememory`. Uninstall lists the size and removal command for each remaining data folder. Use those commands only for data you want to discard. On Linux, disable lingering only if no other user service needs it. Original logs stay.

## Why not just a notes file or another memory?

| Choose | Where it works better |
| --- | --- |
| [CLAUDE.md](https://code.claude.com/docs/en/memory#claudemd-files) | Write exact build rules once. Teammates can review changes in Git. |
| [Claude Code auto memory](https://code.claude.com/docs/en/memory#auto-memory) | Let Claude keep project tricks it discovers, like a test workaround, without running another service. |
| [Mem0](https://docs.mem0.ai/open-source/overview) | Add memory to your own app with a self-hosted API and per-user keys. |
| [LangGraph](https://docs.langchain.com/oss/python/concepts/memory) | Pick which conversations in your agent share state by giving them a common namespace. |

Checked December 28, 2026. Choose GroveMemory when a decision changes in conversation and you need its source, scope and history without maintaining the notes yourself.

## How it works

- A background process saves your screened messages and what they answer as dated Markdown. Hosted models identify decisions, link them to quotes and look for later changes, including relevant GitHub events.
- Code works out which decisions still apply. Search finds evidence. A session's own note can't overrule your words.
- A [hook](docs/hook.md) gives connected sessions current decisions at startup and news as they work. It can pass on a message before the models finish. Models can miss a change or keep a stale decision. [Review and correct it](docs/corrections.md) before relying on it for a release.

## What it costs

| For a month | Estimated USD |
| --- | --- |
| Local service, per 1,000 new messages | [$4.16 for live reading](docs/measuring.md#the-list-of-what-holds) plus [$0.11 for names](docs/measuring.md#redaction). History, GitHub evidence, lookups and usage reviews can add model calls. |
| Session judging, per 1,000 statements | [About $0.45](docs/score.md#cost-of-judging) if deciding disputes costs $0.10 of that. The daily judging limit defaults to $0.50 within the overall limit. |
| Optional server, even when idle | [$5 for Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) plus about [$56 for always-on memory and disk](https://developers.cloudflare.com/containers/platform/pricing/). |
| Server under load | Add [$0.144 per full CPU hour](https://developers.cloudflare.com/containers/platform/pricing/), about $105 at continuous full load. |

For 1,000 new messages in a month, that's **about $4.27 locally or $65-$170 with the server**, plus any extra calls and [storage or request overages](docs/deploy.md#what-it-costs-a-month). These estimates exclude the agents themselves and ignore shared Cloudflare allowances. The [daily limit](docs/reading.md#by-itself) pauses reading and paid lookups. Saving messages and screening names can still cost money.

## What stays private

- **Log access** includes messages and the replies they answer across Claude Code projects and interactive Codex and Copilot sessions, even when disconnected. GroveMemory skips subagent and non-interactive turns when the log identifies them. [Log locations and filters](docs/logs.md).
- **On your computer**, GroveMemory filters known secrets, random strings and your removal list. The original logs stay intact. Local search runs on your computer.
- **Hosted models** through Vercel AI Gateway or OpenRouter see the remaining text to find names and addresses. Decision and evaluation models get screened messages, conversation context and relevant evidence. A relevance check can send your locally filtered prompt and candidate decisions before names are removed. Fresh updates to other sessions can contain names too.
- **After a connected Claude Code session receives a memory**, GroveMemory sends a [short extract](docs/logs.md#after-a-delivery) of what Claude does next to hosted models that check for names. It can include Claude's text, tool names, descriptions, file paths and search terms. By default, session judges then read the redacted extract to assess whether the memory helped.
- **Redaction can miss** passphrases, names in code, shared links and details that identify you in context. [Read the limits](docs/redaction.md) before importing history.
- **With Cloudflare**, the record and search index also live in your account. Text you enter on the page reaches the server before your computer checks it for names.

## Requirements

Installation takes a few minutes and about 1.6 GB on disk. You can ignore npm’s notice about install scripts that did not run. GroveMemory works without them. On minimal Debian or Ubuntu systems, Node 26 needs `libatomic1`. Install it with `sudo apt install libatomic1`.

- macOS with launchd or Linux with a systemd user service and permission to enable lingering. Use [Node.js](https://nodejs.org/) 26 or later with npm, a user-writable global install location and its bin directory on `PATH`.
- [Git](https://git-scm.com/downloads) and [GitHub CLI](https://cli.github.com/). Run `gh auth login` so GroveMemory can check repository activity.
- [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://developers.openai.com/codex/cli/) or GitHub Copilot CLI (tested with 1.0.129) with local logging enabled. Start each installed agent once with `claude`, `codex` or `copilot`. Any one is enough.
- A funded key for [Vercel AI Gateway](https://vercel.com/ai-gateway) or [OpenRouter](https://openrouter.ai/).

## Documentation

- [Benchmark](docs/benchmark.md) · MEME, task by task
- [Briefs](docs/briefs.md) · Project summaries
- [Corrections](docs/corrections.md) · Review a decision
- [Decisions](docs/decisions.md) · What still holds
- [Deploy](docs/deploy.md) · Put the server on Cloudflare with `grovememory deploy` or take it down
- [Evidence](docs/evidence.md) · How a decision ends
- [Export](docs/export.md) · AI Decision Records
- [Hook](docs/hook.md) · Session updates
- [Logs](docs/logs.md) · Which messages count
- [Measurements](docs/measuring.md) · Accuracy and costs
- [Web app](docs/page.md) · Review from a phone or a computer
- [Reading](docs/reading.md#by-itself) · Installation and service
- [Record](docs/record.md) · Storage and erasure
- [Redaction](docs/redaction.md) · What can get through
- [Release](docs/release.md) · Publishing to npm
- [Score](docs/score.md) · How much the memory helps
- [Search](docs/search.md) · Finding evidence
- [Server](docs/server.md) · Sync and remote tools
- [Settings](docs/settings.md) · Folders and configuration
- [Tools](docs/tools.md) · What each answers
- [Usage](docs/usage.md) · Reviewing activity

## Agent skills

The Claude Code plugin supplies the [hook](docs/hook.md) and shell tools for connected sessions without editing settings. For guided first-time setup, ask Copilot to use `grovememory-setup`, use `$grovememory-setup` in Codex or `/grovememory:grovememory-setup` in Claude Code. Ask about a decision to use the memory or describe a problem to run the doctor.

Each plugin includes [grovememory-setup](skills/grovememory-setup/SKILL.md) for installation and connections, [grovememory](skills/grovememory/SKILL.md) for questions about decisions and [grovememory-doctor](skills/grovememory-doctor/SKILL.md) for troubleshooting.

## Built on

- [GroveIndex](https://github.com/clockgrove/groveindex) searches the record. [GitHub CLI](https://cli.github.com/) checks repository events.
- [AI SDK](https://ai-sdk.dev/) calls [Vercel AI Gateway](https://vercel.com/ai-gateway) and [OpenRouter](https://github.com/OpenRouterTeam/ai-sdk-provider). [Zod](https://zod.dev/) checks the results.
- The [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) exposes tools. [YAML](https://eemeli.org/yaml/) reads structured metadata.
- [Marked](https://marked.js.org/) renders Markdown. Fontsource supplies [Familjen Grotesk](https://fontsource.org/fonts/familjen-grotesk) and [Geist Mono](https://fontsource.org/fonts/geist-mono).
- [Cloudflare's SDK](https://github.com/cloudflare/cloudflare-typescript) and [Wrangler](https://developers.cloudflare.com/workers/wrangler/) deploy Workers, Durable Objects, Containers, R2 and Access. [jose](https://github.com/panva/jose) verifies sign-in tokens.

## Get help

Run `grovememory setup --check` or ask Copilot to use `grovememory-doctor`, `$grovememory-doctor` in Codex or `/grovememory:grovememory-doctor` in Claude Code. Use invented examples in [issues](https://github.com/clockgrove/grovememory/issues). Follow the [security policy](SECURITY.md) for vulnerabilities.

## License

[MIT](LICENSE)

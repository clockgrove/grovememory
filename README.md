<img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/logo.png" alt="GroveMemory logo: an elephant with leaves for ears" width="120">

# GroveMemory

[![npm](https://img.shields.io/npm/v/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![Downloads](https://img.shields.io/npm/dm/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![CI](https://github.com/clockgrove/grovememory/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/grovememory/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/grovememory)](https://www.npmjs.com/package/@clockgrove/grovememory)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**One memory of what you said, did and decided, shared by all your coding agents.**

You tell one session to hold the release. An hour later another one is about to publish, and it already knows. GroveMemory picks up decisions from what you type, notices when you change your mind, and tells your other sessions. And any agent can look up what happened in any past session, whichever agent it was in.

- **Nothing to write down.** It learns from the conversations you already have in Antigravity CLI, Claude Code, Codex and GitHub Copilot CLI.
- **It knows what holds now.** A new decision replaces the old one. Ask what the rule was last week, and it can still tell you.
- **It finds what was said and done.** Your words, what agents answered, the commands they ran and what came back. This part runs on your computer, and GroveMemory sends none of it anywhere.
- **Every answer has a source.** You get the exact words, when they were said and where.

## See it work

### It knows what you decided

In one session, you type:

```text
Hold off on publishing until I've checked the prices.
```

In another connected session, this time in Codex, you ask:

```text
Can we ship 2.0 today?
```

That agent already has the hold, in your words. It can tell you what is in the way, and ask whether you have checked the prices. Say "prices are fine, go ahead" in either one, and the hold is over for all of them.

### It remembers how you did it

You fixed something in Codex three weeks ago. Today, in Claude Code, you ask:

```text
How did we get the image upload working again?
```

The agent searches your past sessions and finds what you wrote, the explanation and the command that fixed it:

```text
#2 Mar 11, 4:20 PM codex "Upload fails" · agent · said
> The media tables were still in the old form. The migration fixed it.
#1 Mar 11, 4:20 PM codex "Upload fails" · agent · run
> exec_command
> cmd
> npm run migrate -- --only media
Finished (4000 ms)
> 3 tables changed
```

If you have changed your mind since, the old message says so.

## Quick start

You need [Node.js](https://nodejs.org/) 26 on macOS or Linux, Git and at least one of the agents below. [Full requirements](docs/install.md)

```sh
npm install -g @clockgrove/grovememory
grovememory setup
```

[T3 Code](docs/logs.md#t3-code) needs no extra setup. Search finds what you type under Claude Code, Codex or Antigravity CLI. With decisions on, your messages count just as they do in the agent's terminal. Agent and scheduled prompts stay out of decisions.

[OpenCode](docs/install.md#opencode) has search only. You can find OpenCode sessions from any supported agent and search across agents from OpenCode.

[Pi](docs/install.md#pi) has **search only**, even when you enable decisions for other agents. Ask Pi to find a past session. From any agent, use the `pi` harness filter to search Pi sessions.

Antigravity CLI (`agy`) uses [local MCP tools](docs/install.md#antigravity-cli) for search and decisions. Setup offers to let the four past session tools run without prompting. After reopening, ask Antigravity to use `past_find` with words you remember. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as your own words.

GroveMemory is free and open source, all of it. Setup asks whether you want search only, or search with decisions. Decisions are read by hosted models, which you pay for through your own key. You can add them later by running setup again.

| | Search only | Search with decisions |
| --- | --- | --- |
| Agents can look up past sessions | Yes | Yes |
| Agents know what you decided, and what changed | No | Yes |
| What you pay for | Nothing: it uses no hosted models | The hosted models: about $4 for every 1,000 messages you type, up to your daily limit |
| Needs | Nothing else | A [Vercel AI Gateway](https://vercel.com/ai-gateway) or [OpenRouter](https://openrouter.ai/) key and the [GitHub CLI](https://cli.github.com/) |
| GroveMemory sends out | Nothing | Your messages, after known secrets are removed |
| Disk space | 60 MB and the history | About 1.6 GB more |

Both modes offer [better ordering for session search](docs/search.md#better-ordering-for-past_find) on a supported graphics card. The extra downloads default to yes: about 1 GB on Linux with an NVIDIA card or 600 MB on Apple silicon, and with search only about 1 GB more on disk for GroveIndex. Pass `--no-rerank` to setup to skip them.

`grovememory uninstall` removes it again.

**[Pi Roam](docs/install.md#pi-roam) has search only.** Start a new Pi Roam session after setup. In Pi Roam's shell, run `GROVEMEMORY_PI_ROAM=1 grovememory session past_find blue gate --harness pi-roam`. The four past tools work without a session id even with decisions on.

Quit and reopen Claude Code, Codex, GitHub Copilot CLI, Antigravity CLI, OpenCode or Pi after setup. In Codex, review and trust the GroveMemory hooks.

- **Search only** connects sessions automatically. Even in your own terminal, try `grovememory session past_find blue gate` with words you remember. Use `grovememory session past_read 42` with a result number for context.
- **With decisions**, setup asks whether to connect new interactive sessions automatically (default yes). Connected sessions hear what you type in other sessions. Unattended runs stay disconnected unless you connect them yourself.

Run `grovememory connect` to see the default and the sessions you switched by hand. Use [`grovememory connect on` or `off`](docs/install.md#connect-sessions) to change one session.

For other MCP clients, add `grovememory stdio` as an [MCP server](docs/tools.md#direct-mcp-access). The client can ask and search, but gets no automatic updates and nothing is learned from what you type there.

With decisions on, ask any connected session "What did I decide about publishing?"

## How it works

1. **It reads** what you type to your agents, and takes out known secrets on your computer. A model then takes out names.
2. **It finds decisions**, links each to your words, and looks for later ones that change it. Merged pull requests and closed issues in your repositories count as evidence too.
3. **It tells** each connected session what holds when it starts, and what is new as you work.
4. **It keeps past sessions searchable**, on your computer, also after your agent has deleted its own logs.

An agent can add a note, but it can't change a decision. What you allow in one session doesn't become a permission in another.

## How well it remembers

We ran these tests ourselves. [The benchmark page](docs/benchmark.md) says how, with the limits and the scripts.

### Knowing what holds now

[MEME](https://github.com/seokwonjung-jay/MEME-public) is a public benchmark of what an AI remembers when facts change. We ran it on 80 conversations that played no part in building GroveMemory, and the same model answered for every system:

| What the model gets | Score, of 1.00 |
| --- | --- |
| **GroveMemory** | **0.71** |
| The full conversation | 0.54 |
| A notes file, whole | 0.53 |
| A notes file, from which an agent picks lines | 0.50 |
| Search by meaning | 0.45 |

GroveMemory showed the model a sixth of the full conversation's text. The whole notes file was much smaller: about 630 tokens a question, against GroveMemory's 5,300. It isn't first in every task: the full conversation is better at combining facts, and the notes file is as good at what you took back.

### Finding past sessions

[recall-eval](https://huggingface.co/datasets/huggingface/recall-eval) is a public benchmark with questions about past sessions with coding agents. We typed the 240 questions of one of its sets into each tool and counted, by matching text, how often the answer was in the first 8 results:

| Tool | Answers found, of 240 |
| --- | --- |
| GroveMemory, with a graphics card | 207 |
| [funes](https://github.com/huggingface/funes) | 203 |
| GroveMemory, without one | 196 |
| [agentsview](https://github.com/kenn-io/agentsview) | 147 |
| [MemPalace](https://github.com/MemPalace/mempalace) | 142 |
| [cass](https://github.com/Dicklesworthstone/coding_agent_session_search) | 123 |
| [memex](https://github.com/nicosuave/memex) | 108 |

With a graphics card, GroveMemory is level with funes, which ranks with the same open model. Without one it uses no model, and funes ranks better: its first result has the answer 137 times, and ours 81 times. By the benchmark's own score it is 199 with a card and 182 without, and funes publishes 196. The sessions are funes' own history. An earlier version of GroveMemory was behind funes on these questions.

**Months of history.** With 715 sessions of another developer added, the history covers ten months and about 100 million tokens, far more than a model can read at once. The answer was then in the first 8 results 195 times with a graphics card and 187 without, and 196 times with funes.

**Is `grep` enough to find something?** Yes, with a strong model. Claude Sonnet 5.6, free to search as often as it liked, found 116 of 120 answers in those ten months with a plain shell over the logs, and 113 with GroveMemory. With the work split between Claude Code and Codex it was 115 and 113. GroveMemory took about 40% less text, but found no more answers. What `grep` can't do is search logs that are gone, and Claude Code [deletes its own after 30 days](https://code.claude.com/docs/en/settings-reference#cleanupperioddays) unless you change that. And `grep` helps only an agent that thinks of looking. GroveMemory tells it what you decided.

**Long chats.** On [LongMemEval](https://github.com/xiaowu0162/LongMemEval), 500 questions about long chat histories, Claude Sonnet 5.6 got 96.4% right with GroveMemory's search. That says more about Sonnet: on 100 of the questions it did as well or better with the whole history and no memory at all. The much smaller GPT-4.1 mini got 85.3%, where a plain search by meaning has published scores of 87.5% and 89.9% with the same model and judge.

## What to know first

- **It reads every project.** Your agents' logs on this computer are read for all projects. Connecting a session decides who is told, not what is read.
- **With decisions on, hosted models see your messages**, after known secrets are removed. They are paid for with your gateway key, not with your agent's subscription. A private detail can slip through. [What leaves your computer](docs/privacy.md)
- **Past sessions stay until you remove them**, longer than your agent's own logs. You can [remove](docs/privacy.md#local-session-history) a message, a session, a project or everything before a day.
- **The models that read decisions cost about $4 for every 1,000 messages you type.** That goes to your gateway, none of it to us. You set a daily limit, and reading stops there. [Costs](docs/costs.md)
- **It can be wrong.** A model can miss a decision or keep an old one, so check the source before something you can't undo. [Correct a decision](docs/corrections.md)

## When to use something else

We built GroveMemory for our own coding sessions. It's open source, and there is nothing to buy. Something simpler is often enough:

- **Finding something in logs you still have:** let your agent `grep` them.
- **A rule that never changes**, such as a build command, belongs in `CLAUDE.md` or `AGENTS.md`, where your team can review it.
- **Memory for the users of your own app** is what [Mem0](https://github.com/mem0ai/mem0), [Hindsight](https://github.com/vectorize-io/hindsight) and [Supermemory](https://github.com/supermemoryai/supermemory) are made for.
- **What an agent learned about your code** is what your agent's own memory keeps.

GroveMemory is for what *you* decided and did, across all your sessions and agents, and for knowing when it stopped being true.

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
| Let agents look up past sessions | [Past sessions](docs/tools.md#past-sessions) |
| Search them yourself in a browser | [The search page](docs/page.md#past-sessions-on-this-computer) |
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

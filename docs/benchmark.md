# Benchmarks

GroveMemory's author ran all of these. Each part says how, and what the limits are. The scripts run GroveMemory's part again.

- [Changed decisions](#changed-decisions-meme): MEME, what an AI remembers when facts change.
- [Past coding sessions](#past-coding-sessions-recall-eval): recall-eval, one search for each question beside five other tools, over ten months of history, and by an agent with a shell.
- [Long chat histories](#long-chat-histories-longmemeval): LongMemEval, a model that answers with the search.

## Changed decisions: MEME

GroveMemory on [MEME](https://github.com/seokwonjung-jay/MEME-public) ([paper](https://arxiv.org/abs/2605.12477)), a public benchmark of what an AI remembers over many sessions when facts change. Run on December 29, 2026, and the whole notes file on January 1, 2027.

### Result

80 conversations of about 35,000 tokens, none of them used while building GroveMemory. OpenAI's GPT-6 Luna answered for every system, three rounds each. A score is the share of right answers in a task, and the overall score is the mean of the six tasks, as in the paper. Intervals come from drawing the conversations again.

| System | Overall, with its 95% interval | Recall | Rule applied | Taken back | Left in doubt | History | Combine |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GroveMemory | **0.71** (0.68 to 0.73) | 1.00 | **0.78** | 0.68 | **0.27** | 0.91 | 0.61 |
| Full conversation | 0.54 (0.52 to 0.56) | 1.00 | 0.31 | 0.11 | 0.04 | **0.97** | **0.79** |
| Notes file, whole | 0.53 (0.49 to 0.57) | 0.99 | 0.56 | **0.71** | 0.17 | 0.11 | 0.66 |
| Notes file, picked lines | 0.50 (0.46 to 0.54) | 1.00 | 0.55 | 0.70 | 0.18 | 0.11 | 0.45 |
| Search by meaning | 0.45 (0.42 to 0.47) | 0.97 | 0.29 | 0.19 | 0.04 | 0.62 | 0.56 |

GroveMemory leads the lines picked from a notes file, the comparison chosen before the run, by 0.21 (0.17 to 0.25). It leads the whole notes file by 0.18 (0.13 to 0.22), the full conversation by 0.17 (0.14 to 0.20) and search by meaning by 0.26 (0.23 to 0.30).

| Task | The question is about |
| --- | --- |
| Recall | something to repeat word for word |
| Rule applied | a change that sets off a rule given earlier |
| Taken back | something the person withdrew |
| Left in doubt | an old fact that a change makes uncertain |
| History | every past value, in order |
| Combine | facts from several sessions |

| System | Tokens for each question | Model cost of writing one conversation's memory |
| --- | --- | --- |
| GroveMemory | 5,300 | $0.14, without screening for names |
| Full conversation | 33,300 | none |
| Notes file, whole | 630 | $0.34, in its second writing |
| Notes file, picked lines | 41 | $0.25, with a call for each question |
| Search by meaning | 5,800 | under $0.01 |

### Beside the paper

One more round of GroveMemory's answers used the paper's answering model and judge, GPT-4.1 mini and GPT-4o. It scored 0.56 (0.53 to 0.59). In the paper's table 2 the best of six memory systems, its notes file, has 0.42, the full conversation 0.41, search by meaning 0.33, Mem0 0.28, search by words 0.25, Karpathy Wiki 0.10 and Graphiti 0.03.

This is not like for like. The paper covers all 100 conversations. Its memory systems write with GPT-4.1 mini too, while GroveMemory writes with its default, the newer Gemini 3.8 Flash. With Claude Opus 4.7 writing and Claude Sonnet 4 answering, the paper's notes file has 0.55 in one run on 20 conversations (table 4).

### How it was run

- The rules, the systems and the main comparison were written down, and the version of GroveMemory fixed, before any of the 80 conversations was read. The other 20, `pl_001` to `pl_010` and `sw_001` to `sw_010`, were used while building it.
- **GroveMemory** gets each of the person's messages with the assistant's message that it answers, at the time the conversation gives. The answering model sees every page of `what_holds` and one `search_memory` with the question. Models and settings are the defaults. Names are not looked for, as the people are invented.
- **The notes file** is the authors' `md_file` agent with GroveMemory's writer, Gemini 3.8 Flash. Its output limit is 8,000 tokens a call in place of 2,000, because that model reasons before it answers. The agent reads its own notes and hands over the lines it picks. In the run with the whole file, the answering model gets everything in it, as with a `CLAUDE.md`. For that run the same agent wrote its notes again, since we had kept only the picked lines.
- **Search by meaning** is the authors' `dense` agent: text-embedding-3-small, the best 5.
- For the three tasks on changes, an answer counts only if the one before the change was right too.
- Claude Haiku 5.5 judged, with MEME's own prompts, in place of GPT-4o, which OpenAI ends in January 2027. On the 20 other conversations the two agreed on 568 of 570 answers.
- A second model, Claude Opus 5.6, checked 150 of the verdicts, drawn at random, without seeing the system or the verdict. No person checked them. It disagreed with 3, all of them answers that the judge failed: two of the notes file and one of the full conversation.
- For speed, a part of the notes and answers went through OpenRouter, the rest through Vercel AI Gateway, with the same models.

### Limits

- The version measured is the one of December 29, 2026, just before 1.0.0. What changed since is how a search collects its results, for speed: some searches give a few other messages. MEME wasn't run again for later versions.
- GroveMemory's memory was written once, and how much a second writing would move its score is not known. The notes file was written twice, so a part of the 0.03 between its two rows may come from that.
- MEME's conversations are invented and in English, about personal life and software work.

### Run it again

It takes a clone of this repository with [Node.js](https://nodejs.org/) 26, Python 3.12 and an AI Gateway key, and costs about $70 for everything above. Each step resumes from what is on disk and stops after spending `MOST` dollars. Start with the 20 conversations of `SET=used`.

```sh
corepack pnpm install
mkdir -p evals/results/meme && cd evals/results/meme
git clone https://github.com/seokwonjung-jay/MEME-public && git -C MEME-public checkout c34f44b
curl -fLO https://huggingface.co/datasets/meme-benchmark/MEME/resolve/v1.1/meme_filler32k.json
python3.12 -m venv env && env/bin/pip install openai numpy tiktoken
cd ../../..
export AI_GATEWAY_API_KEY=... SET=used MOST=5
meme() { evals/results/meme/env/bin/python evals/meme/meme.py "$@"; }
meme convert && meme read
for kind in dense md whole; do meme context $kind; done
for system in grovememory full whole md dense; do
  meme answer $system luna 1 && meme judge $system luna 1
done
meme score
```

## Past coding sessions: recall-eval

GroveMemory 1.2.0 on the funes-memory set of [recall-eval](https://huggingface.co/datasets/huggingface/recall-eval): 240 questions about 139 real sessions with coding agents, 38,703 messages in all. Each question went word for word into each tool's main search, once. Run on December 31, 2026 and January 1, 2027.

### Result

**By the benchmark's own score,** which takes the first 8 results and the position of the messages they show:

| Tool | First result | First 8 | Mean reciprocal rank |
| --- | --- | --- | --- |
| GroveMemory, with a graphics card | 123 | **199** | **0.620** |
| [funes](https://github.com/huggingface/funes) 1.14.0, [as it publishes](https://huggingface.co/datasets/dacorvo/funes-recall-eval) | 117 | 196 | 0.593 |
| GroveMemory, without one | 75 | 182 | 0.460 |

**By matching text,** which works for every tool's replies. An answer is found when the results show a passage of a message that the benchmark marks as right. Of 240:

| Tool | First result | First 3 | First 8 | Whole reply | Typical reply, in characters |
| --- | --- | --- | --- | --- | --- |
| GroveMemory, with a graphics card | 136 | 179 | **207** | **210** | 20,900 |
| [funes](https://github.com/huggingface/funes) 1.16.0 | **137** | **180** | 203 | 205 | 19,300 |
| GroveMemory, without one | 81 | 150 | 196 | 206 | 20,800 |
| [agentsview](https://github.com/kenn-io/agentsview) 0.53.0 | 63 | 96 | 147 | 177 | 11,600 |
| [MemPalace](https://github.com/MemPalace/mempalace) 3.12.1 | 68 | 109 | 142 | 159 | 22,000 |
| [cass](https://github.com/Dicklesworthstone/coding_agent_session_search) 0.12.0 | 45 | 74 | 123 | 132 | 30,000 |
| [memex](https://github.com/nicosuave/memex) 0.43.5 | 71 | 97 | 108 | 108 | 32,300 |

- **With a graphics card, GroveMemory and funes are level**, however many results count. In the first 8 the lead is 1.7 points, with a 95% interval of -2.9 to 5.8.
- **Without one, funes ranks better.** It is ahead by 23.3 points in the first result (15.4 to 31.2) and by 12.5 in the first 3 (6.2 to 18.8). In the first 8 the 2.9 points between them are within the margin of error.
- **Both are clearly ahead of the other four** in the first 8. GroveMemory without a card leads agentsview by 20.4 points (13.8 to 27.1).

Without a card, GroveMemory uses no model at all, and a typical search takes about 0.1 seconds on our computer. With one it takes 0.6. The card adds [better ordering](search.md#better-ordering-for-past_find) with gte-reranker-modernbert-base, the open model that funes ranks with too. We studied how funes works before we added it.

### A larger history

Months of work don't fit into a model's context. Here 715 sessions of another developer, on 16 projects, join the 139. That makes 854 sessions from January to October 2026 and about 100 million tokens, all in English. The questions are the same 240, without naming a project or a time.

| Tool | Sessions | First result | First 3 | First 8 | Typical search |
| --- | --- | --- | --- | --- | --- |
| GroveMemory, with a graphics card | 139 | 136 | 179 | 207 | 0.6 s |
| | 854 | 133 | 172 | 195 | 0.8 s |
| funes 1.16.0, with it too | 139 | 137 | 180 | 203 | 0.3 s |
| | 854 | 125 | 175 | 196 | 0.7 s |
| GroveMemory, without one | 139 | 81 | 150 | 196 | 0.1 s |
| | 854 | 70 | 147 | 187 | 0.3 s |

- **Each tool loses some answers, GroveMemory with a card the most.** With nearly eight times the text, its first 8 results lose 12 of them, or 5.0 points (1.7 to 8.3). Without a card they lose 9, and funes loses 7.
- **With a card, GroveMemory and funes are still level:** funes is ahead by 0.4 points in the first 8 (-4.2 to 5.0), and GroveMemory by 3.3 in the first result (-2.5 to 9.6).
- **GroveMemory read all 854 sessions in 36 seconds** without a model. funes, which also prepares a search by meaning, took about 15 minutes for the added 715 with the card.
- The added sessions are about other projects, so they get in the way less than ten months of one project would. This set was used while 1.2.0 was built, but the questions asked here weren't.
- We first added 680 sessions of another set, and then both. Those are mostly in Chinese and Portuguese, so we dropped them for English alone. With them, GroveMemory without a card had 191 in the first 8, and with both sets 186.
- We ran only the two best tools this way.

### Beside an agent with a shell

Claude Sonnet 5.6 got 120 of the questions, drawn at random, and could search as often as it liked. Once it had GroveMemory, and once only a shell with `rg`, `grep` and Python over the raw logs. It named up to 8 places, the best first. In the later two tests GroveMemory ran without a graphics card.

| Logs | Sonnet with | Right message among the 8 | Right message first | Typical input tokens over all its turns |
| --- | --- | --- | --- | --- |
| 139 sessions of one agent | GroveMemory 1.1.1 | 118 | 112 | 51,200 |
| | A shell | 115 | 106 | 56,500 |
| The same, half of them Codex's | GroveMemory 1.2.0 | 113 | 107 | 48,700 |
| | A shell, told where both agents keep their logs | 115 | 105 | 80,200 |
| | A shell, told nothing | 115 | 107 | 76,300 |
| 854 sessions of one agent | GroveMemory 1.2.0 | 113 | 105 | 51,800 |
| | A shell | 116 | 108 | 86,600 |

- **With a strong model, `grep` finds as much.** In the first 8 the two are level in all three tests. GroveMemory's lead is 2.5 points for one agent's sessions (-0.8 to 6.7), -1.7 for two agents' (-6.7 to 3.3) and -2.5 over ten months (-6.7 to 1.7). Only in the first test did it put the right message first more often, by 5.0 points (1.7 to 9.2).
- **GroveMemory reads less.** In the later two tests Sonnet took in about 40% less text with it. Over ten months a question took 9 seconds, and 24 with the shell, side by side on our busy computer.
- **Which questions they miss:** in the first test GroveMemory alone missed 1, the shell alone 4 and both 1. For two agents, with the shell told where to look, it was 5, 3 and 2, and over ten months 5, 2 and 2. So one of them finds 118 or 119 of the 120. That says little about using both: two runs of the shell, told and not told, also reach 118 together.
- For the second test we rewrote a random half of the sessions as Codex logs, as only 15 of the questions have their answer in the set's own Codex sessions alone.
- All logs were still there. Claude Code [deletes its own after 30 days](https://code.claude.com/docs/en/settings-reference#cleanupperioddays) unless you change that, and a shell can't search what is gone.
- We didn't run the other tools this way.

### How it was run

| Tool | Its search | Local models |
| --- | --- | --- |
| GroveMemory | `past_find` | none, or with a card gte-reranker-modernbert-base on 60 candidates, as setup chose |
| funes | MCP `recall` | bge-small-en-v1.5 and gte-reranker-modernbert-base |
| agentsview | MCP `search_content`, hybrid, all scopes, 10 results and again 36 | granite-embedding-30m-english |
| cass | `cass search --robot`, hybrid, 10 results and again without a limit, cut at 30,000 characters | all-MiniLM-L6-v2 |
| memex | MCP `search`, hybrid | embeddinggemma-300m |
| MemPalace | MCP `mempalace_search`, 5 results and again 14, for a reply as long as GroveMemory's | embeddinggemma-300m, the one it recommends, and again its default, all-MiniLM-L6-v2 |

- Each tool was the newest release on December 31, 2026, and MemPalace on January 1, 2027. We chose tools that search the logs agents already keep on the computer. [claude-mem](https://github.com/thedotmack/claude-mem) 18.4.0 has no score: its import of earlier chats covers only the last 30 days, and it keeps what a model notes about them in place of the messages, so neither way of counting works.
- All ran on one computer, a Ryzen 9 5900XT with an RTX 2060 SUPER under WSL2, and the others without network. funes ranked on the card too. Each had read all 139 sessions, and no search failed or fell back to a simpler one.
- Where a tool has two settings, each column shows the better one. MemPalace's default, 5 results with the smaller model, has 97 in the first 8. We left out `mempalace sweep`, its optional second pass over every message, which would have taken hours here.
- **How we match text:** a result counts when it shows 40 letters and digits in a row of a right message, and no more than 5 messages in all sessions have those 40. We settled on it after we had GroveMemory's first scores and before any other tool ran. After a first look we fixed a fault in it, for every tool: escaped line breaks in replies broke matches.
- **What we changed on the way:** GroveMemory 1.1.1 found 193 in the whole reply the day before. 1.2.0 was built on other sets of recall-eval, and from this one we used only the totals. The run without a card, the count by the first results, the benchmark's own score and agentsview's second setting came after the first scores.
- A first try of funes, 14 questions, was thrown away because we hadn't downloaded its ranking model.

### Limits

- We have the benchmark's own score only for GroveMemory. The one of funes is its own, for an earlier version. GroveMemory 1.1.1 had 159, as it put its results in three lists by kind, with what the person typed first.
- funes was developed with these questions, and the sessions are its own history.
- It is one of the benchmark's four sets. We used the others to build 1.2.0, so their scores would say little.
- GroveMemory and funes print messages next to a match, which count as shown, also in the benchmark's own score. That helps both. A longer reply helps in the column for the whole reply.

### Run it again

It takes a clone of this repository with [Node.js](https://nodejs.org/) 26, Python 3.12 and a few minutes, and it's free. To run another tool, make the call in the table above. `card` uses the GroveMemory installed on this computer, with better ordering on. Leave it out without one. Write its replies to a file named after it, such as `funes.jsonl`, with `{"id": …, "text": …}` on each line, and name it in `recall score`.

```sh
corepack pnpm install
mkdir -p evals/results/recall && cd evals/results/recall
for file in questions.jsonl traces.parquet; do
  curl -fLO https://huggingface.co/datasets/huggingface/recall-eval/resolve/e47b98d5/funes-memory/$file
done
python3.12 -m venv env && env/bin/pip install pyarrow
cd ../../..
recall() { evals/results/recall/env/bin/python evals/recall/recall.py "$@"; }
recall logs && node evals/recall/ask.ts fill
node evals/recall/ask.ts plain && node evals/recall/ask.ts card
recall score card plain
recall hits card plain
curl -fL -o evals/results/recall/score.py https://huggingface.co/datasets/huggingface/recall-eval/resolve/e47b98d5/score.py
for run in card plain; do
  python3.12 evals/results/recall/score.py evals/results/recall/questions.jsonl evals/results/recall/$run-hits.jsonl
done
```

For the larger history, go on with this. It downloads the other 715 sessions and replaces the replies:

```sh
curl -fL -o evals/results/recall/larger.jsonl \
  https://huggingface.co/datasets/huggingface/recall-eval/resolve/e47b98d5/thomasmustier-pi-sessions/sessions.jsonl
recall logs larger && node evals/recall/ask.ts fill
node evals/recall/ask.ts plain && node evals/recall/ask.ts card
recall score card plain
```

## Long chat histories: LongMemEval

GroveMemory 1.1.0 on [LongMemEval-S](https://github.com/xiaowu0162/LongMemEval) ([paper](https://arxiv.org/abs/2410.10813)): 500 questions, each about its own history of some 50 chats and 170,000 tokens, as Sonnet counts them. It tests [the tools over past sessions](tools.md#past-sessions), without any decisions. Run on December 31, 2026 and January 1, 2027.

### Result

One answer for each question. A score is the share of right answers, with its 95% interval. Intervals come from drawing the questions again. We had named the run with GPT-4.1 mini as the main one in advance.

| Search | Answered by | Benchmark's judge | Raw-RAG paper's judge |
| --- | --- | --- | --- |
| **GroveMemory** | Claude Sonnet 5.6 | **96.6%** (95.0 to 98.0) | **96.4%** (94.6 to 98.0) |
| By meaning, with a reranker | Claude Sonnet 5.6 | 89.6% (86.8 to 92.2) | 89.6% (86.8 to 92.2) |
| GroveMemory | GPT-4.1 mini | 82.0% (78.6 to 85.4) | 85.3% (82.1 to 88.3) |

With Sonnet, GroveMemory leads the search by meaning by 7.0 points (4.2 to 10.0), question by question. But it searched several times, and the search by meaning once. By kind of question, with the benchmark's judge:

| The question is about | Questions | GroveMemory, Sonnet 5.6 | By meaning, Sonnet 5.6 | GroveMemory, GPT-4.1 mini |
| --- | --- | --- | --- | --- |
| Several chats | 133 | **94.0%** | 78.9% | 68.4% |
| Dates and order | 133 | **96.2%** | 86.5% | 80.5% |
| A fact that changed | 78 | **100%** | 97.4% | 89.7% |
| What the person said in one chat | 70 | **100%** | 98.6% | 98.6% |
| What the assistant said in one chat | 56 | 96.4% | **98.2%** | 98.2% |
| What the person likes | 30 | 93.3% | 93.3% | 60.0% |

| Search | Answered by | Input tokens over all turns, on average | Median time |
| --- | --- | --- | --- |
| GroveMemory | Claude Sonnet 5.6 | 18,900 | 4.5 s |
| By meaning, with a reranker | Claude Sonnet 5.6 | 18,200 | 2.6 s, without the search |
| GroveMemory | GPT-4.1 mini | 106,500 | 15 s |

### Beside what others publish

**With the same answering model and judge, GroveMemory isn't ahead.** [The Raw-RAG paper](https://arxiv.org/abs/2610.30755) has scores for GPT-4.1 mini with a plain search by meaning and a reranker. GroveMemory is level with one and behind the other:

| Search, answered by GPT-4.1 mini | Score |
| --- | --- |
| By meaning, Qwen3 Embedding 4B and Qwen3 Reranker 4B | 89.9% |
| By meaning, text-embedding-3-small and Cohere Rerank 3.5 | 87.5% |
| GroveMemory | 85.3% (82.1 to 88.3) |

**With stronger models, the best published scores lie close together.** These are the ones we found at 90% or more that name their answering model. We ran only our own.

| System | Right, of 500 | Answered by | Judged by |
| --- | --- | --- | --- |
| [ContextStream](https://contextstream.io/benchmarks) | 96.8% | Claude Opus 5.5 | GPT-4o |
| GroveMemory | 96.6% | Claude Sonnet 5.6 | GPT-4o |
| [Exabase M-1](https://exabase.io/research/exabase-achieves-state-of-the-art-on-longmemeval-benchmark) | 96.4% | Gemini 3 Flash | Gemini 3 Flash |
| [Agent Zero Memory](https://arxiv.org/abs/2608.29606) | 95.6% | GPT-5.5 | not named |
| [Chronos](https://arxiv.org/abs/2603.16862) | 95.6% | Claude Opus 4.6 | GPT-4o |
| [Mem0](https://github.com/mem0ai/memory-benchmarks) | 94.8% | GPT-5 | GPT-5 |
| [Hindsight](https://vectorize.io/articles/longmemeval-explained) | 94.6% | a Gemini model | a Gemini model |
| [Supermemory](https://supermemory.ai/research/runs/longmemeval/) | 94.0% | Claude Sonnet 5.5 | GPT-4o |
| [Mastra](https://mastra.ai/research/observational-memory) | 93.6% | GPT-5 mini | GPT-4o |
| [Zep](https://www.getzep.com/research/memory-benchmarks/) | 90.2% | GPT-5.4 | GPT-5.4 |

It doesn't show which memory is better. The models and judges differ, and a few points are within the margin of error. ContextStream used half of the questions to choose its settings and has 96.0% on the other half. Mastra's own figure of 94.9% is the mean of six kinds of question. Supermemory also shows 97% in an [older report](https://supermemory.ai/research/longmembench), which calls it recall.

**No memory is needed here.** We gave Claude Sonnet 5.6 the whole history and no tools, on 100 of the questions drawn at random:

| Sonnet with | Benchmark's judge | Raw-RAG paper's judge | Input tokens, on average |
| --- | --- | --- | --- |
| The whole history | 98.0% (95.0 to 100) | 96.0% (92.0 to 99.0) | 168,800 |
| GroveMemory | 98.0% (95.0 to 100) | 93.0% (88.0 to 97.0) | 19,100 |
| By meaning, with a reranker | 90.0% (84.0 to 95.0) | 90.0% (84.0 to 95.0) | 17,900 |

By the benchmark's judge, GroveMemory is level with the whole history. By the paper's judge, the whole history is 3.0 points ahead (0.0 to 7.0). GroveMemory reads a ninth of the text. But each of these histories fits into the model's context, and months of work with coding agents don't. [A larger history](#a-larger-history) tests that. Honcho reports [92.0%](https://blog.plasticlabs.ai/research/Benchmarking-Honcho) for Gemini 3 Pro with the whole history.

### How it was run

- The rules, the two scores to reach (87.5% and 89.9%) and the version were written down before any question was read. Nothing changed after the first answer was judged. Prompt caching was turned on before that, after 141 answers. The comparisons with search by meaning and with the whole history were added after GroveMemory's scores were known, each with rules of its own and one try.
- **GroveMemory** has a store for each question, filled by its log reader. The model gets the four tools and calls them as often as it likes, three times in a typical question.
- **Search by meaning** is built like the Raw-RAG paper's: windows of 256 tokens, the 128 nearest to the question, and the best 15 by a reranker, shown as whole messages. It searches once. Its models are others, BGE base and BGE reranker v2 m3, which run on our own graphics card. All marked evidence was in what it found for 408 of the 479 questions that have any.
- **Answers:** the Raw-RAG paper's prompt. Sonnet ran in Claude Code with no tools but GroveMemory's, and without memory, settings or instruction files. It wasn't asked to write out its reasoning, as the paper's prompt does. Chats dated after a question stay in the history, and the prompt says not to use them.
- **Judges:** GPT-4o with the benchmark's own prompts, once, and GPT-4o mini with the Raw-RAG paper's prompt, three times.

### Limits

- Near the top, scores say little: some of the answers judged wrong are right, and some questions have no clear answer.
- The chats are mostly invented and in English, about everyday life. They aren't work with a coding agent.

### Run it again

It takes a clone of this repository with [Node.js](https://nodejs.org/) 26, the `claude` CLI, an AI Gateway key for the judges, Python 3.12 and, for the search by meaning, a graphics card with 8 GB. Judging one run costs about $0.45, and the answers of GPT-4.1 mini about $14. Sonnet uses your Claude plan. OpenAI ends all three of its models used here on January 14, 2027. For the third row run `lme answer mini` too, with `MOST=16`. Each step resumes from what is on disk and stops after spending `MOST` dollars.

```sh
corepack pnpm install
mkdir -p evals/results/longmemeval && cd evals/results/longmemeval
git clone https://github.com/xiaowu0162/LongMemEval && git -C LongMemEval checkout 9e0b455
curl -fLO https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json
python3.12 -m venv env && env/bin/pip install numpy tiktoken torch transformers
cd ../../..
export AI_GATEWAY_API_KEY=... MOST=2
py() { evals/results/longmemeval/env/bin/python "evals/longmemeval/$@"; }
lme() { node evals/longmemeval/run.ts "$@"; }
lme fill && py search.py
for run in sonnet plain whole; do lme answer $run && py judge.py $run && lme judge $run; done
lme score sonnet plain
lme score whole sonnet # the 100 questions of sample.json
```

`answer.txt` and `judge.txt` are prompts from [the Raw-RAG paper](https://arxiv.org/abs/2610.30755), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

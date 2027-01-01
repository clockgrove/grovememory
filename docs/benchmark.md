# Benchmarks

- [Changed decisions](#changed-decisions-meme): MEME, what an AI remembers when facts change.
- [Past coding sessions](#past-coding-sessions-recall-eval): recall-eval, one search for each question, beside four other tools.
- [Long chat histories](#long-chat-histories-longmemeval): LongMemEval, a model that answers with the search.

## Changed decisions: MEME

GroveMemory on [MEME](https://github.com/seokwonjung-jay/MEME-public) ([paper](https://arxiv.org/abs/2605.12477)), a public benchmark of what an AI remembers over many sessions when facts change. Run on December 29, 2026.

### Result

80 conversations of about 39,000 tokens, none of them used while building GroveMemory. OpenAI's GPT-6 Luna answered for every system, three rounds each. A score is the share of right answers in a task, and the overall score is the mean of the six tasks, as in the paper.

| System | Overall, with its 95% interval | Recall | Rule applied | Taken back | Left in doubt | History | Combine |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GroveMemory | **0.71** (0.68 to 0.73) | 1.00 | **0.78** | 0.68 | **0.27** | 0.91 | 0.61 |
| Full conversation | 0.54 (0.52 to 0.56) | 1.00 | 0.31 | 0.11 | 0.04 | **0.97** | **0.79** |
| Notes file | 0.50 (0.46 to 0.54) | 1.00 | 0.55 | **0.70** | 0.18 | 0.11 | 0.45 |
| Search by meaning | 0.45 (0.42 to 0.47) | 0.97 | 0.29 | 0.19 | 0.04 | 0.62 | 0.56 |

GroveMemory leads the notes file, the comparison chosen before the run, by 0.21 (0.17 to 0.25). It leads the full conversation by 0.17 (0.14 to 0.20) and search by meaning by 0.26 (0.23 to 0.30).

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
| Notes file | 41 | $0.25, with a call for each question |
| Search by meaning | 5,800 | under $0.01 |

### Beside the paper

One more round of GroveMemory's answers used the paper's answering model and judge, GPT-4.1 mini and GPT-4o. It scored 0.56 (0.53 to 0.59). In the paper's table 2 the best of six memory systems, its notes file, has 0.42, the full conversation 0.41, search by meaning 0.33, Mem0 0.28, search by words 0.25, Karpathy Wiki 0.10 and Graphiti 0.03.

This is not like for like. The paper covers all 100 conversations. Its memory systems write with GPT-4.1 mini too, while GroveMemory writes with its default, the newer Gemini 3.8 Flash. With Claude Opus 4.7 writing and Claude Sonnet 4 answering, the paper's notes file has 0.55 on 20 conversations (table 4).

### How it was run

- The rules, the systems and the main comparison were written down, and the version of GroveMemory fixed, before any of the 80 conversations was read. The other 20, `pl_001` to `pl_010` and `sw_001` to `sw_010`, were used while building it.
- **GroveMemory** gets each of the person's messages with the assistant's message that it answers, at the time the conversation gives. The answering model sees every page of `what_holds` and one `search_memory` with the question. Models and settings are the defaults. Names are not looked for, as the people are invented.
- **The notes file** is the authors' `md_file` agent with GroveMemory's writer, Gemini 3.8 Flash. It gets 8,000 tokens a call in place of 2,000, because that model thinks first. The agent reads its own notes and hands over the lines it picks.
- **Search by meaning** is the authors' `dense` agent: text-embedding-3-small, the best 5.
- For the three tasks on changes, an answer counts only if the one before the change was right too.
- Claude Haiku 5.5 judged, with MEME's own prompts, in place of GPT-4o, which OpenAI ends in January 2027. On the 20 other conversations the two agreed on 568 of 570 answers.
- A second model, Claude Opus 5.6, checked 150 of the verdicts, drawn at random, without seeing the system or the verdict. No person checked them. It disagreed with 3, all of them answers that the judge failed: two of the notes file and one of the full conversation.
- For speed, a part of the notes and answers went through OpenRouter, the rest through Vercel AI Gateway, with the same models.

### Limits

- GroveMemory's author ran it.
- The version measured is the one of December 29, 2026, just before 1.0.0. What changed since is how a search collects its results, for speed: some searches give a few other messages.
- Each memory was written once. How much a second writing would move the score is not known.
- A notes file that is loaded whole into every question was not tested.
- MEME's conversations are invented and in English, about personal life and software work.

### Run it again

It takes Python 3.12 and an AI Gateway key, and costs about $40 for everything above. Each step goes on from what is on disk and stops at `MOST` dollars. Start with the 20 conversations of `SET=used`.

```sh
mkdir -p evals/results/meme && cd evals/results/meme
git clone https://github.com/seokwonjung-jay/MEME-public && git -C MEME-public checkout c34f44b
curl -fLO https://huggingface.co/datasets/meme-benchmark/MEME/resolve/v1.1/meme_filler32k.json
python3.12 -m venv env && env/bin/pip install openai numpy tiktoken
cd ../../..
export AI_GATEWAY_API_KEY=... SET=used MOST=5
meme() { evals/results/meme/env/bin/python evals/meme/meme.py "$@"; }
meme convert && meme read && meme context dense && meme context md
for system in grovememory full md dense; do
  meme answer $system luna 1 && meme judge $system luna 1
done
meme score
```

## Past coding sessions: recall-eval

GroveMemory 1.2.0 on the funes-memory set of [recall-eval](https://huggingface.co/datasets/huggingface/recall-eval): 240 questions about 139 real sessions with coding agents, 38,703 messages in all. Each question went word for word into each tool's main search, once. Run on December 31, 2026 and January 1, 2027.

### Result

Found means that the reply shows a passage of a message that answers the question.

| Tool | Found, of 240 | Decisions, of 77 | Investigations, of 85 | Test and build results, of 78 | Typical reply, in characters |
| --- | --- | --- | --- | --- | --- |
| **GroveMemory**, with a graphics card | **210 (88%)** | 67 | 76 | 67 | 20,900 |
| **GroveMemory** | **206 (86%)** | 64 | 74 | 68 | 20,800 |
| [funes](https://github.com/huggingface/funes) 1.16.0 | 205 (85%) | 66 | 76 | 63 | 19,300 |
| [agentsview](https://github.com/kenn-io/agentsview) 0.53.0 | 177 (74%) | 46 | 72 | 59 | 11,600 |
| [cass](https://github.com/Dicklesworthstone/coding_agent_session_search) 0.12.0 | 132 (55%) | 36 | 52 | 44 | 30,000 |
| [memex](https://github.com/nicosuave/memex) 0.43.5 | 108 (45%) | 26 | 42 | 40 | 32,300 |

**GroveMemory and funes are level.** The lead of 2.1 points with a graphics card has a 95% interval of -2.1 to 6.2, and the one of 0.4 without has -4.2 to 5.0. The leads over the other three are clear: with a card 13.8 points over agentsview (7.9 to 19.6), 32.5 over cass and 42.5 over memex.

Without a card GroveMemory uses no model at all. The card adds [better ordering](search.md#better-ordering-for-past_find). The 4 more that it found here are within the margin of error too.

### How it was run

- The rules were written down before the runs, and each number is from one run. Two things came later: the run without a card, for readers who have none, and the one with longer replies for agentsview.
- GroveMemory 1.1.1 found 193 (80%) the day before. What 1.2.0 improved was built on other sets of recall-eval. Of this set we had seen only the totals.
- Each tool was the newest release on December 31, 2026 and ran on one computer, without network, over the same logs in Claude Code's form. Where a tool offers search by meaning with a local model, it was on: in funes, agentsview, cass and memex. funes also reorders its results with a model, here on the graphics card.
- The better of two settings counts for agentsview and cass. agentsview has the limit that gives its longest replies, and found 155 by default. cass has no limit, with replies cut at 30,000 characters, and found 127 with ten results.
- A passage is 40 letters and digits in a row that stand in at most 5 messages of all sessions. After a first look the count was corrected, for every tool, to read the escaped line breaks of tools that answer in JSON.

### Limits

- GroveMemory's author ran it.
- funes was developed with these questions, and the sessions are its own history.
- This isn't the benchmark's own score, which counts the first 8 results of a ranking. GroveMemory answers with three lists by kind and not with one ranking, so we counted what a reply shows, the same way for every tool.
- A longer reply finds more by itself.
- It is one search, typed as the question. An agent can search again when it finds nothing.

### Run it again

It takes Python 3.12 and about two minutes, and it's free. `card` uses the GroveMemory installed on this computer, with better ordering on. Leave it out without one. To score another tool, write its replies to a file of the same form.

```sh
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
```

## Long chat histories: LongMemEval

GroveMemory 1.1.0 on [LongMemEval-S](https://github.com/xiaowu0162/LongMemEval) ([paper](https://arxiv.org/abs/2410.10813)): 500 questions, each about its own history of some 50 chats and 115,000 tokens. It tests [the tools over past sessions](tools.md#past-sessions), without any decisions. Run on December 31, 2026.

### Result

One answer for each question. A score is the share of right answers, with its 95% interval.

| Search | Answered by | Benchmark's judge | Paper's judge |
| --- | --- | --- | --- |
| **GroveMemory** | Claude Sonnet 5.6 | **96.6%** (95.0 to 98.0) | **96.4%** (94.6 to 98.0) |
| By meaning, with a reranker | Claude Sonnet 5.6 | 89.6% (86.8 to 92.2) | 89.6% (86.8 to 92.2) |
| GroveMemory | GPT-4.1 mini | 82.0% (78.6 to 85.4) | 85.3% (82.1 to 88.3) |

With Sonnet, GroveMemory leads the search by meaning by 7.0 points (4.2 to 10.0), question by question. By kind of question, with the benchmark's judge:

| The question is about | Questions | GroveMemory, Sonnet 5.6 | By meaning, Sonnet 5.6 | GroveMemory, GPT-4.1 mini |
| --- | --- | --- | --- | --- |
| Several chats | 133 | **94.0%** | 78.9% | 68.4% |
| Dates and order | 133 | **96.2%** | 86.5% | 80.5% |
| A fact that changed | 78 | **100%** | 97.4% | 89.7% |
| What the person said in one chat | 70 | **100%** | 98.6% | 98.6% |
| What the assistant said in one chat | 56 | 96.4% | **98.2%** | 98.2% |
| What the person likes | 30 | 93.3% | 93.3% | 60.0% |

| Search | Answered by | Tokens read for each question | Typical time |
| --- | --- | --- | --- |
| GroveMemory | Claude Sonnet 5.6 | 18,900 | 4.5 s |
| By meaning, with a reranker | Claude Sonnet 5.6 | 18,200 | 2.6 s, without the search |
| GroveMemory | GPT-4.1 mini | 106,500 | 15 s |

### Beside what others publish

**GroveMemory's 96.6% is the highest score in this table.** The other scores are the best that each project publishes. We ran none of them.

| System | Score | Answered by |
| --- | --- | --- |
| **GroveMemory** | **96.6%** | Claude Sonnet 5.6 |
| [Agent Zero Memory](https://arxiv.org/abs/2608.29606) | 95.6% | GPT-5.5 |
| [Chronos](https://arxiv.org/abs/2603.16862) | 95.6% | Claude Opus 4.6 |
| [Mastra](https://mastra.ai/research/observational-memory) | 94.9% | GPT-5 mini |
| [Mem0](https://github.com/mem0ai/memory-benchmarks) | 94.8% | GPT-5 |
| [Hindsight](https://vectorize.io/articles/longmemeval-explained) | 94.6% | a Gemini model |
| [Supermemory](https://supermemory.ai/research/runs/longmemeval/) | 94.0% | Claude Sonnet 5.5 |
| [Zep](https://www.getzep.com/research/memory-benchmarks/) | 90.2% | GPT-5.4 |

It doesn't show which memory is better. The answering models differ, some projects used another judge, and a few points are within the margin of error. Supermemory's run is the closest to ours, with the Sonnet before ours and the same judge. Its model got 5,000 tokens from one search, and ours read 18,900 over several.

With the same answering model and judge, GroveMemory isn't ahead. [One paper](https://arxiv.org/abs/2610.30755) has scores for GPT-4.1 mini, a small model, with the judge we call the paper's:

| Search, answered by GPT-4.1 mini | Score |
| --- | --- |
| By meaning, with large models for the search | 89.9% |
| By meaning, with small models for the search | 87.5% |
| GroveMemory | 85.3% (82.1 to 88.3) |

### How it was run

- The rules, the two bars and the version were written down before any question was read. Nothing changed after the first answer was judged, but for one setting that lowers the price of repeated text. The comparison with search by meaning was added after GroveMemory's scores were known, with rules of its own and one try.
- **GroveMemory** has a store for each question, filled by its log reader. The model gets the four tools and calls them as often as it likes, three times in a typical question.
- **Search by meaning** is the paper's: windows of 256 tokens, the 128 nearest to the question, and the best 15 by a reranker, shown as whole messages. It searches once. The models are BGE base and BGE reranker v2 m3. All marked evidence was in what it found for 408 of the 479 questions that have any.
- **Answers:** the paper's prompt. Sonnet ran in Claude Code and got the prompt without the form for writing out its reasoning. Chats dated after a question stay in the history, and the prompt says not to use them.
- **Judges:** GPT-4o with the benchmark's own prompts, once, and GPT-4o mini with the paper's prompt, three times.

### Limits

- GroveMemory's author ran it.
- The lead may come from searching several times as much as from the search itself.
- Near the top, scores say little: some of the answers judged wrong are right, and some questions have no clear answer.
- The chats are mostly invented and in English, about everyday life. They aren't work with a coding agent.

### Run it again

It takes the `claude` CLI, an AI Gateway key for the judges, Python 3.12 and, for the search by meaning, a graphics card with 8 GB. Judging one run costs about $0.45, and the answers of GPT-4.1 mini about $14. Sonnet uses your Claude plan. Each step goes on from what is on disk and stops at `MOST` dollars.

```sh
mkdir -p evals/results/longmemeval && cd evals/results/longmemeval
git clone https://github.com/xiaowu0162/LongMemEval && git -C LongMemEval checkout 9e0b455
curl -fLO https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json
python3.12 -m venv env && env/bin/pip install numpy tiktoken torch transformers
cd ../../..
export AI_GATEWAY_API_KEY=... MOST=2
py() { evals/results/longmemeval/env/bin/python "evals/longmemeval/$@"; }
lme() { node evals/longmemeval/run.ts "$@"; }
lme fill && py search.py
for run in sonnet plain; do lme answer $run && py judge.py $run && lme judge $run; done
lme score sonnet plain
```

`answer.txt` and `judge.txt` are prompts from [the paper](https://arxiv.org/abs/2610.30755), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

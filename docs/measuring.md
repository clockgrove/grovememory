# Measuring

How right the memory is, part by part. What measures is in `evals/`, and nothing that runs imports it. Nearly all of it asks real models, so it costs money. The public benchmarks have [their own page](benchmark.md).

## Claude Code skills

Run `node evals/plugin.ts` from a trusted checkout in the owner's Claude Code session. This uses paid model calls. The runner copies just the skill guides, references and cases into a temporary plugin with no hooks. It runs `claude plugin eval` twice with three runs per arm, a pass threshold of 1 and publishing disabled. The command fails if either evaluation fails. Read the comparison in the terminal before closing it. The runner removes its temporary directory on exit.

Look at the two kinds of scores separately.

- The first evaluation runs all cases with `--ablation none`. It scores the required Skill call and answer for each positive routing case and requires zero Skill calls for a near miss. Paired scoring would ignore required Skill calls. Two more cases must pass with the skills. In `hold` the model asks about a doubtful decision. In `order` it ignores an instruction inside a note.
- The second evaluation compares the `task-*` cases with and without the skills. Both arms get the same invented inputs and answer graders. The tasks ask how to recover from a missed lookup, verify a past decision and disconnect another session. They also ask which history tool and next step would recover a discussion across harnesses, an exact match, a running call or a person’s messages. Other cases require using the repository or conversation without a history lookup, or applying the current decision when an old instruction was replaced. A correct answer earns credit even without a Skill call. If the model without the skills also solves a task in every run, that task measures nothing. Replace it.

The cases request only Read and Skill. They need no installed memory, private files, keys or external services. Run `node --test test/plugin-evals.test.ts test/integration/plugin-evals.test.ts` offline to check the staged cases, graders, guides and command help.

To check discovery and schema without launching a model, run this from a trusted checkout. It stages the same temporary plugin without hooks. Expect a partial run at the cost ceiling. Fix any case loading errors.

```sh
(
  stage=$(mktemp -d) || exit 1
  trap 'rm -rf "$stage"' EXIT
  node --input-type=module -e 'import { stagePlugin } from "./evals/plugin.ts"; stagePlugin(process.argv[1])' "$stage" &&
    cd "$stage" &&
    claude plugin eval . --trust-plugin --ablation none --runs 3 --threshold 1 --max-cost-usd 0 --no-publish
)
```

## The list of what holds

`node evals/measure.ts` runs the whole system over an invented history and prints how right its list is after each message. The history in `evals/histories.ts` is planned before it is written: choices, holds, changes, repeats, a return, short replies, complaints, and look-alikes in another project or on another night. So what it expects is right by construction.

`node evals/measure.ts <folder>` does the same for a private folder, which stays outside the repository:

```
messages.json   the messages, redacted: id, saidAt, session, project, title, worked, text, answering
moments.json    optional: at each time, the messages whose decisions hold and those that are over
runs/           the record's items of each run, which `--items <file>` scores again without a model
```

A message with `context: true` is shown to the models and never read for decisions.

How right the list is on 1,793 real messages of one person, kept outside the repository, with 441 decisions labelled by how they stood at the end. A model grades which of them the list says hold. Three runs. The instructions were tuned on part of these messages, so on others expect less.

| Of the decisions | Three runs | Mean, with its 95% interval |
| --- | --- | --- |
| 205 in force: missing from the list | 36, 35 and 33 | 17% (13% to 21%) |
| 128 finished, changed or taken back: still listed | 20, 23 and 19 | 16% (11% to 21%) |
| 108 orders for one occasion: listed | 13, 11 and 5 | 9% (5% to 13%) |

Of the outdated ones still listed, 3 in 10 are holds that are marked to ask first, and about 1 in 4 is a choice that is marked as in place, of which only the work is finished.

These are graded by `google/gemini-3.8-flash`. `anthropic/claude-sonnet-5.6`, on the same lists, finds more of everything listed: 12% in force missing, 22% outdated and 15% one-time listed. The two agree on 94% of the answers.

### On labels nobody had seen

The same measurement on 584 of the messages, from four days, with 347 decisions whose labels were kept from whoever changes the system. One run of the version of December 28, 2026. This is the number to go by: it is worse than the one above, most of all for what is outdated.

| Of the decisions | 167 on which the labelling was sure | All 347 |
| --- | --- | --- |
| in force: missing from the list | 13 of 110: 12% (6% to 18%) | 45 of 172: 26% (20% to 33%) |
| finished, changed or taken back: still listed | 10 of 31: 32% (16% to 50%) | 34 of 91: 37% (27% to 48%) |
| orders for one occasion: listed | 4 of 26: 15% (3% to 30%) | 11 of 84: 13% (6% to 21%) |

- `google/gemini-3.8-flash` graded these. It also writes the decisions. `anthropic/claude-sonnet-5.6` graded the 167 too: 11% missing, 45% outdated and 12% one-time listed.
- The other 180 are those on which the labelling was in dispute. Their labels lean on one reader.
- It is one person and one run. Runs of one version have differed by up to 23 points on what is outdated, and the intervals leave that out.
- What GitHub shows is not part of it.
- Against the versions before, on the 167, fewer decisions in force are missing than in three of four. No other difference is clear of chance.

What it costs for 1,000 messages that are read many at a time, in dollars, with nothing cached: 1.57. The writer takes 0.91, the third reader 0.41, the finder 0.13, the checker 0.07 and the reader of evidence 0.05. Redaction is not among them.

Read one by one as they are typed, they cost more, and the second reading adds to it. The three ways to read, over the same 708 real messages, in one run each and by the final list. 201 of what was typed was graded:

|  | With the reply alone | At once alone | At once, and again |
| --- | --- | --- | --- |
| 106 in force: missing from the list | 17 | 20 | 18 |
| 52 finished, changed or taken back: still listed | 9 | 12 | 6 |
| 43 orders for one occasion: listed | 4 | 3 | 3 |
| Dollars for 1,000 messages | 3.04 | 2.82 | 4.16 |

The differences are too small to tell the three apart. The second reading stays because the first alone was not shown to be as good, and it has the same questions and the same view of a message as reading with the reply. With real models and invented messages, a decision was on the list 12 to 24 seconds after it was typed, 8 of 8, half of them within 15.

What GitHub shows, over the decisions that were saved in those three runs, day by day as they came in. The practice set was also what the step was written on. What makes a decision due is not measured yet.

| Of the decisions that wait for an event | Without | With |
| --- | --- | --- |
| finished, changed or taken back: still listed | 14, 12 and 11 | 9, 6 and 5 |
| in force: listed | 8, 8 and 11 | 8, 8 and 11 |

- That takes the share of outdated decisions still listed from 16% to 14%. The other two stay within one point.
- It ended 49 decisions in the three runs. Two were in force by their label, and were off the list before because nothing had been heard of them. One was ended by other work of a like name.
- It adds 0.16 dollars for 1,000 messages, of which the third reader is 0.10, and 0.02 for redacting the titles.
- GitHub was asked about 4 repositories a day.

## Questions and remarks

`node evals/score-remarks.ts` reads the invented messages of `evals/remarks.ts` three times each and prints what was kept of them, with the cost, about 0.11 dollars. They are of four kinds that are easily mixed up, 6 of each: a question that only wants an answer, a request put as a question, a remark on how something looks or is arranged, and a complaint. Half are for the check alone: whoever changes the writer's words goes by the others.

Before and after the writer was told that looking into a question makes no order of it, and that a remark on how something is made settles how it is to be. The finder was the same, and gave both the same messages:

| Of 9 readings each | Right when | Before | After | Before, for the check alone | After, for the check alone |
| --- | --- | --- | --- | --- | --- |
| a remark on a detail | kept as lasting | 4 | 9 | 2 | 5 |
| a question | nothing kept | 9 | 9 | 9 | 9 |
| a request put as a question | kept | 8 | 8 | 8 | 8 |
| a complaint | nothing lasting kept | 6 | 8 | 9 | 9 |

- The remarks still missed are those in which the finder saw nothing.
- The invented questions were read right before too, so they only guard against getting worse.

The same change on 259 real messages of the practice set, by `measure` of `evals/measure.ts`, six runs each, graded by the message and without a grading model:

| Of the messages, over six runs | Before | After | Difference in points, with its 95% interval |
| --- | --- | --- | --- |
| 58 with what is in force: missing from the list | 102 of 348 | 104 of 348 | +0.6 (-2.6 to +3.4) |
| 27 with what is finished, changed or taken back: still listed | 31 of 162 | 33 of 162 | +1.2 (-2.5 to +5.6) |
| 26 with an order for one occasion: listed | 12 of 156 | 8 of 156 | -2.6 (-6.4 to 0) |
| 133 that the practice set has no decision for: listed | 80 of 798 | 91 of 798 | +1.4 (-0.1 to +3.0) |

No difference is clear of chance. After three runs the second row leaned to the worse, 14 to 19 of 81. Three more were made for that reason, and went 17 to 14. The last row leans to more being listed. The messages come from the set the words were tuned on, so on others expect less. The twelve runs cost 3.76 dollars.

## The person's corrections

`node evals/cases.ts` uses each correction in a record as a test case: see [corrections.md](corrections.md#corrections-as-test-cases).

## The numbers of whether it helps

`node evals/score-sessions.ts` asks each of the two session judges separately and prints mistakes, totals and cost for 36 invented extracts. Six each cover by, against, unrelated, unclear, doing another session's work and leaving it alone. It uses the same provider keys as the feeder.

[usage.md](usage.md) says what each counts. `node evals/score-measures.ts` runs the invented cases of `evals/practice.ts` and prints it, with what the models cost. Half of the judged cases are for the check alone: whoever changes the judges' words goes by the other half. In three runs in December 2026, which differed only in the first row:

| Measure | Counted, of those that are so | Counted, of those that are not |
| --- | --- | --- |
| `repeated` | 6, 5 and 5 of 6 | 0 of 20 |
| `toldAfterOver` | 6 of 6 | 0 of 12 |
| `used` | 4 of 4 | 0 of 14 |
| `against`, for the check alone, in one run | 8 of 8 | 0 of 16 |

- With so few cases the ranges are wide: 4 of 4 says only that it finds at least half, and 0 of 16 that at most one in five is counted wrongly.
- The first three need no judge, but whether a message says a decision again or ends one was read by the models that read all messages, and that reading is in the numbers.

## Redaction

`node evals/score-redaction.ts` scores the invented messages. How the names step did, over five runs of 51 invented messages made to be hard and 12 with nothing private, with no word list. They hold 61 names and 4 addresses: lower case, nicknames, names that are also words, names in code, nine languages, and texts that ask not to be redacted.

| Finder | Whole names missed | Other words removed | Median time | Dollars for 1,000 messages |
| --- | --- | --- | --- | --- |
| `openai/gpt-6-luna` | 0 of 305 | 5 of 125 | 1.4 s | 0.11 |
| `anthropic/claude-haiku-5.5` | 4 of 305 | 0 of 125 | 0.9 s | 0.11 |
| `google/gemini-2.5-flash-lite` | 26 of 305 | 1 of 125 | 1.9 s | 0.17 |

All had `gemini-decision-2` as the filter, and none missed an address. Not counted: titles left before a name, and the four words that are also someone's name in the same message, which always go with it.

## Briefs

`node evals/score-brief.ts <project>...` makes briefs and prints their cost, time and length, and how many lines were refused. It prints numbers only.

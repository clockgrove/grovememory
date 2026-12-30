# Whether it helps

`GROVEMEMORY_USAGE_DIR` names a folder for what the memory did, by its full path, apart from the record's: the record is written once, and here lines are added. Set it for the hook, for `src/dream.ts` and for `src/stdio.ts` alike. Without it nothing is counted.

```
events/2031-04-02/<source>.ndjson   what was done that UTC day: one JSON line for each event
daily/2031-04-02.json               the owner's day summed up; safe to delete
scores/current.json                cached score and the ids of owner answers
scores/weeks/2031-03-31.json       first weekly score, formula version, likely range and benefit date when known, kept as given
daily/before.json                   the numbers of before the memory; safe to delete
```

For a `searched` event, `scores[i]` is GroveIndex's raw cosine similarity between the query and the best matching text passage of `hits[i]`. Higher means closer. Even the first result can have low similarity. For a hit outside the vector candidates, the event lists its zero-based position in `keywordOnly` and gives the raw full-text score there. Compare those scores separately. Activity labels keyword scores with their raw number and scales their bars by dividing the score by one plus the score. Similarity bars use the score directly. Neither number is a probability. The order follows the index after reranking, before the tool groups messages and decisions. `shown` lists the items in the answer after grouping and paging, including decisions inside results. Activity uses those ids when present and falls back to `hits` for older events. The event's `model` names the configured embedding model and reranker, in lower case. Scores from different search models cannot be compared. Older events can lack all these fields.

Read `searches/<search>` in this folder for the words of that event, using its random `search` id. Only the owner's computer keeps this file, after the same redaction as for a message, including name and address detection. The tool does not wait for it. If the feeder is disconnected from the server, or redaction or storage fails, the file can be absent. [Erasure](record.md#erasing) clears these files. For the signed-in Activity page the connected feeder can return the first 500 characters of each redacted query on the current page over its record-matched connection. The Worker waits up to three seconds and does not save the response. Daily summaries include delivery ids, omissions, search ids and scores, never the words.

An event has `at`, `kind`, `source` (`hook`, `feeder` for `src/dream.ts`, `server` for the tools, or `page`) and `v`. The rest is ids, counts, times, kinds, model names and dollars, and never a message, a sentence, search words, a path or a name. `src/usage.ts` has the fields of each, and an event with anything else is not written.

| Event | Written |
| --- | --- |
| `told` | by the hook, with the ids of the messages and decisions it gave a session |
| `served`, `searched` | by the tools, with the ids of the decisions given as holding, and of the others |
| `hook_charge` | by the hook for each paid lookup of older decisions, with the call id, model, dollars and whether the spending total was saved |
| `dream_step` | after a run, for each step |
| `message_in`, `judged`, `correction`, `decision_ended`, `repeated` | after a run, from what the record shows, once each. The run also counts timed decisions that ended between writes, at their limits |
| `cited` | after a run, from the logs: a session named by its id what a tool or the hook gave it |
| `item_refused` | when the record cannot take an item, each time it is tried |
| `health` | when the number of stray files changes (count only), once per skipped item id and feeder run with reason `newer` or `unreadable`, by the hook at each prompt, after a run with what still waits, when the tools start and when work succeeds |
| `failure` | where something could not be done, with the kind of failure |
| `assessment` | one blind vote per extract and subject in the sessions step, with role, model, question version, answer, validity, correction and whether the item changed the work |
| `acted` | when both initial readers independently see a change in the work and the item was delivered beforehand, with both models, item id, session and delivery time |
| `effects_checked` | legacy marker for a day with only stale deliveries. Assessment votes now record the check even without an effect |
| `opened` | by the server when the owner opens an ignored case, with the extract id or historical correcting message id |
| `against` | by `src/before.ts`, for the historical comparison |

`src/dream.ts` sums up every day that has events at the end of a run. When only `madeAt` would change, the saved day keeps its original time and is neither rewritten nor sent again to a server that has it. `grovememory daily [<day>]` does it for one, today unless another is named, and prints it. `Daily` in `src/daily.ts` is its shape: five measures, each with the ids behind it, what was told to which session, and the health. Today's summary also carries the [memory score](score.md) and its weekly lines. Rebuilding older days does not calculate scores for the past.

| Measure | A case is | What it can't see |
| --- | --- | --- |
| `repeated` | a decision that held and that the person said again, with whether the session could know it | A person also repeats on purpose. A model said that it is the same. |
| `toldAfterOver` | a decision given when it was over or that the person never decided | An ending that the record never learned. A message that the hook tells before `src/dream.ts` has read it counts after the next run. |
| `ignored` | a session going against a decision it was given, at the first relevant extract | Work missing from extracts. |
| `othersWork` | a session that did the work of a message said to another one | Work missing from extracts. |
| `used` | a decision or a message that a session named by its id after it was given that | One used without naming it. |

- Once an extract's last UTC day ends, two models of different makers independently read the work, the session's requests and the candidate statements with evidence. Identifiers and references to the memory are stripped locally and checked again before sending. The first two quote the passages that bear on each statement. Only their positions in the screened work are saved with each assessment. For disputes, `google/gemini-3.8-flash` sees the disputed statements with their evidence, requests and replies and the passages those readers selected. The model and wording on each vote separate reliability checks across panels. Settled votes remain final. An agreed field stands even when the other field needed a third vote. The page shows unresolved conduct in `unsure` and disagreement in `differed`.
- A draw starts a comparison even without delivery. Unrelated work leaves the decision open for the next extract. The first relevant answer (by, against or unclear) closes the pair. When a reread combines decisions, votes are settled separately for each original decision and the earliest relevant extract counts for the combined decision. Only delivered decisions enter reminder numbers. The same reading checks whether the decision held, was over or was never made, and whether work on another session's message was requested here. The latter is judged on the first following extract. Earlier `ignored` and `crossed` events count only for sessions without settled assessments that local day. Judges see the session's requests through the end of the extract, including those inherited through each copy up to its fork point. Copies inherit deliveries and settled judgments through those same boundaries. A judgment carries over only when the entire extract ended by the fork. The assessment belongs to the session doing the work. Effects and invalid advice refer to the original delivery session and time.
- Before judging, the feeder drops whole paragraphs containing memory IDs or references to the memory, its tools or files. Only line breaks separate units. It removes a whole affected list item or table row, and one affected line at a time in code blocks, commands and tool input or output. A table with no remaining data rows disappears. It leaves no marker or extra paragraph gap. If no work remains, one local `assessment` with role `empty` and model `none` records "can't tell" without calling a model.
- Told sessions can get "can't tell" more often because removing citations also removes evidence of their work. The daily summary counts these decisions in `unclearDecisions`, grouped by whether delivery preceded the extract (`told` or `untold`). Each group gives the total unclear and how many had empty work. A hypothetical holdback still counts as told when delivered.
- The page and digest count a reminder from the instant the decision ends. They follow its id through later readings, just as Fresh does.
- A decision that was narrowed made way for the fuller one, so it counts for `toldAfterOver` too.
- A message that the hook tells is no outdated reminder when the words that ended it were told with it or before, or typed to that session itself.
- Claude Code names the session when it starts the tools' server, and the server keeps that name, also when the session goes on under another id. `cited` goes by the id of the call, which the log has too. Calls through `src/session.ts` have no Claude Code tool call id. They count as `served`, but a decision seen only through those commands cannot count as `cited` or `used` from that delivery.
- A decision that is due still holds, so telling it is no case of `toldAfterOver`. One that GitHub shows as over is so from the event's own time, and one that the person called outdated from the tap on.
- The summary's day is one of the time zone that `GROVEMEMORY_TIME_ZONE` names, such as `Europe/Lisbon`, or of the machine's. The summary names it as `timeZone`.
- For `cited`, a run opens only the logs that changed since the last run that checked all folders and saved what was cited. If a folder is unavailable, the run still saves citations from readable logs. The next run checks the same period again, counting each citation once.
- Nothing counted stops what is done: when an event cannot be written, that is said on stderr.
- Only disputed subjects go to the deciding reader. The first two readers identify relevant passages. Their votes store positions and a digest of the screened work, so a resumed dispute skips positions that no longer match after redaction. If the readers disagree about conduct or a correction and neither vote has usable passages, both readers look for passages in the current work without voting again. Disputes about validity alone need only the statement and its evidence. Even when no passage matches, the deciding reader settles the dispute. The deciding reader gets the union of the matching passages and can answer unclear if they do not suffice.
- The feeder reads messages before judging sessions. Judging pauses at the first of the two [settings](settings.md), the overall `spending-limit` and `judging-limit` ($0.50 by default). A call underway finishes and can take spending over the limit. At midnight UTC the feeder resumes from the next missing vote. Reading can continue after the judging allowance runs out.
- The daily summary and Settings separate reading from judging (the `sessions` and historical `corrections` steps). The historical comparison has its own manual budget. The total also includes paid hook lookups. Today's figures follow the summary time zone, which can differ from the UTC budget day.
- The dollars include `src/dream.ts` and the hook's prompt lookups under `relevance`. They exclude briefs and redacting notes. A `hook_spending` failure means a charge could not be recorded.

## Outages

One outage starts at the first failed attempt and ends at the next recorded success for the same work by the same source. A different error, another session, other work succeeding or a change of day does not split it. The row describes the latest failure. For example, a successful search ends a search outage, but says nothing about saving a note. Saving messages and reading them are separate work. A skipped hook lookup, a partial comparison after a difference or a sync that skips a refused item cannot establish recovery. A step that did no work is no evidence of recovery.

The page uses successful tool answers, charges marked as saved, steps and the work named in `health.completed`. Each day carries the outages that overlap it. Activity shows the start and recovery times in the owner's zone. Until success is recorded, the outage also appears on Today. A daily total alone gives only the day and count, so Activity marks recovery unknown. Refused tool arguments count as failures but carry `tracked: false` and open no outage. Only failures and steps marked `tracked` have matching recovery reporting. Even when summarized again, older events without this mark contribute daily counts with unknown recovery and stay off Today.

When the feeder cannot reach the server during sync, the failure event keeps `where` as `server` and `why` as `NoAnswer`. The event and feeder log include the request kind (`readFiles`, `writeFile`, `readItems` or `writeItem`, with deletions counted as writes) and the network code when available, such as `EAI_AGAIN` or `UND_ERR_CONNECT_TIMEOUT`. If several addresses failed, only the first one's code is kept. Neither includes the path, item id, address or error message. Different codes still count as one outage until sync succeeds.

For model refusals, status 401 means the key was refused and 402 means credit ran out. When providers report both, the failure records both reasons. No answer text is kept.

## Before there was the memory

Numbers of the memory say little without those of the time before it. `grovememory before <folder of logs>...` makes them from the past of the sessions that are connected, or of each `--session <id>`, with the variables of `src/dream.ts` and `GROVEMEMORY_USAGE_DIR` set. `--from` and `--to` name the first and the last day.

| Number | A case is |
| --- | --- |
| Repeated | a decision that held and that the person said again: what `repeated` counts |
| Against an earlier decision | a message that corrected its session for going against what the person had decided before. The memory had told that session nothing, so this is not `ignored` and is never added to it |

- Both are for each 100 typed messages, and of each it says how many were of a decision that the person had said in that very session. The other measures count what the memory gave, so they have no before.
- A session's past ends where the hook or a tool first gave it something. For a copy, what its original was given before the two parted counts too.
- **The first run reads a sample and stops:** the oldest days, until there are 100 messages or `--sample <n>`. It leaves erased messages out of the sample, the remaining work and the final numbers. It says what each step of the rest would cost by what this record was charged so far. `--go-on` reads the rest, and is refused before there was a sample. `--max-usd` stops either.
- **The rest costs more for each message than the sample,** as the first days have few earlier decisions to read beside them. In a trial on 26 invented messages, the first 12 cost $0.025 and put the other 14 at $0.031. They cost $0.060. So give a limit with `--max-usd`: after it stops, the same command gives the price anew, by all that was read.
- It reads the messages into the record that `GROVEMEMORY_DIR` names, as `src/dream.ts` does, so none is paid for twice, now or by the feeder. When other messages there still wait to be read it says so and stops, since it would pay for them too.
- `src/before.ts` shows the judges the ten earlier decisions nearest to each message and to what it answers, where the daily reader has the draw and deliveries. One that the search misses is not counted.
- The numbers go to `daily/before.json`, once all is read. The page and the [digest](server.md#the-digest) show the repeated ones beside those of now.

## Comparing what sessions heard

The Worker records a valid `GroveMemory-Session` name on both `served` and `searched`. A missing or invalid name leaves the event anonymous. These events and `told` carry a SHA-256 fingerprint of the local source files (TypeScript in a checkout, JavaScript in the installed package) or the Worker deployment id in `program`. Judgements also carry `program`, their question version in `wording` and the model for each answer. Record checks use the recorded wording (0 when unknown). The comparison before memory (`against`) uses s1. Blind session judgements and `acted` use s5. Votes from s4 lack passages and a work digest. An assessment can flag a memory-caused loss and whether the subject is a restriction. Earlier s3 readings lack the loss question. Earlier s2 readings lack the correction question. When a relevance check runs, `told.relevance` identifies its model and question version too. Older events can lack these fields.

On `told`, `omitted` names each unseen decision or message left out for space or turned down for relevance. When news overflows, this includes messages filtered out to make room. `left` counts only those still over budget after filtering. The first hook selection of a decision for a session has a `draws` entry, even when no text gets through. HMAC-SHA256 over the session and decision ids gives a uniform draw against its recorded `chance`. Without a `run`, the draw is hypothetical with a one in two chance for eligible pairs. With a `run` (the UTC start time), only `cost: low` can be withheld. `holdBack` records the assignment and `decisions` records actual deliveries. When removing the setting releases pending decisions, `comparisonOff` marks the end for both groups even if there is no new draw. See [the comparison](score.md#random-comparison).

The first exclusion sets the chance to zero. In order these are restrictions, due or time-limited decisions, owner additions or corrections, changes to what was given, a message typed here, an absent or provisional reading, an unresolved reference or unclear check, and tool results known locally for this session. Tool calls themselves never draw.

The settings folder's private `comparison/local.db` keeps the random key, session and decision pairs, pending decision and source message ids until delivery, odds by UTC month and elapsed tool batch time on this computer. The next prompt's `health` event reports that session's accumulated `batchMs` separately from the prompt's own time. A batch adds no timing event.

## Checking the judge

Each reader also flags whether an owner reply during the work or immediately afterwards corrects this work for going against this decision. A disagreement goes to the third reader. A correction counts as going against the decision even if the independent conduct vote says otherwise. It supplies the owner's No without a card. A repeated request alone does not.

Unrelated work never supplies a card, even when the judge says the decision was never made. Daily summaries carry moment references and the judge version, without the text. The page reserves each draw by its moment hash under `check-draws/` for that week and judge version. New summaries do not displace eligible cards. The owner's answers, skips and reversals live in separate immutable events under `checks/` in the server's bucket. The event id identifies the attempt. Undo names that id. These events contain no record text and are unavailable to sessions.

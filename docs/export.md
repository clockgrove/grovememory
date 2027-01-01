# AI Decision Records

`GROVEMEMORY_DIR=<folder> grovememory export <new or empty folder>` writes each decision as an [AIDR 0.1](https://github.com/snapsynapse/aidr) document: every `standing` one and every one with a time limit, in force or not, and every one those link to. Timed decisions give the time said and the scheduled end in `GROVEMEMORY_TIME_ZONE` or the computer's zone. For work now due or a hold renewed without a new deadline at or after expiry, the scheduled end appears as "Previous limit". The documents are made from the record and never read back.

A folder export contains no swearing in the prose or quotations. The exporter rewords the prose to preserve its meaning and marks each omission in a quotation with `[…]`.

A model judges swearing in context. It reads only the prose and quotations in the selected documents. The exporter needs the usual [model key](settings.md) for a nonempty export. If a review fails, it writes no documents.

The record keeps the original words. Sessions still get them too, including when they ask for one decision with `statement_history` and `format: aidr`. Use the folder export for sharing.

| AIDR | From the record |
| --- | --- |
| Position | what the person agreed to, with its session, agent and model; their own words when they agreed to none |
| Title, Arbitration | the sentence, marked as the person's or a model's, with the original words quoted below it |
| Context | the message when it says more, and what it was answering |
| `supersedes`, `superseded_by` | the decision it took the place of, and the one that replaced or ended it |
| Evidence | the message, the whole chain, linked and quoted, and what showed that an event happened |

- What nobody said is `not stated`. That is always so for the question and the provider, which the record does not keep. The arbiter is `the person`: set `GROVEMEMORY_ARBITER` to show a name, for the export or the tools. It goes into the documents only.
- What an agent said has the stance `abstain`, and the document says why: the record does not tell a recommendation from a question or a choice.
- `status` is `open`, with no Arbitration, for a leaning and for what is unsure.
- Numbers follow the order in which decisions were received, so they stay the same as the record grows. Those withdrawn or not exported leave gaps.

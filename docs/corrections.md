# Corrections

`correct` in `src/corrections.ts` records what the person says of one decision with a tap, as a `correction`, and `undo` takes it back. No model checks it.

A tap sent again with the same id must match the decision, answer, source and `sampled` flag. Retrying a spot check from Decisions keeps the sampling flag from Today. Undo uses the original id with `-undone` appended and must name the same item. The page accepts matching retries without writing again and returns 409 if the id belongs to a different write.

| `says` | It means | What holds with it |
| --- | --- | --- |
| `still true` | It holds now | From the tap on, as if they had said it again: a new date, no longer stale or unsure, and listed again if it was over. One that is due stays due only while it is read as an `until`. If reread as a lasting decision, it holds without being due |
| `outdated` | It was right, and is over | It ends at the tap. Before, it held |
| `only once` | It was an order for one occasion | It lasts `once`, at every time: off the list, and what it had replaced holds again |
| `wrong` | They never decided that | It is taken back at every time, and its message is read again |

- The newest word wins, whether typed or tapped. So one that was `outdated` holds again when they say it again, and one that was `wrong` counts again when they tap another answer later.
- A tap on one that only says an earlier one again is about the line on the list when it says how that stands now (`still true`, `outdated`), and about its own message when it says what it was (`only once`, `wrong`).
- `only once` and `wrong` also count for those that had only said that decision again by then. They would come up in its place otherwise.
- `outdated` on one that was replaced leaves what took its place. `still true` on it makes what took its place make way.
- For `wrong` the writer sees the message with the sentences that are wrong and those that stay, and writes what else there is, if anything. What it writes counts only as long as the correction does. That is part of the step `decisions`.

## Writing a decision

The same signed-in owner who can tap can send these same-origin JSON requests. The page supplies a fresh record id of at most 121 characters for each write. Keep it for retries. A retry must match the saved text and scope, or the saved text, target and sampling flag for a sentence edit. An audience change must match the target and `all`. The server also recognises the original request after the feeder redacts names during sync. It keeps a digest of those fields and the kind and id with the record until erasure. A conflicting write returns 409. The add, reword and audience routes return `{"saved":"<id>"}`. For add and reword, the text must contain something besides whitespace and fit in 2,000 UTF-16 code units. A 400 response gives the reason in `error` for blank or overlong text.

- `POST /page/add` takes `{"id":"pick","text":"Keep the blue jars.","applies":["kiln"]}`. Give one project name, or `"everywhere"` instead of the array. The id is the decision's. It holds immediately as a standing decision. A later decision can replace or end it.
- `POST /page/reword` takes `{"id":"edit","decision":"pick","text":"Keep the cobalt jars."}`. Editing a random spot check also sends `"sampled":true` so the [memory score](score.md) can count the edit against Right. The newest active wording supplies the sentence at every time. The id, original words, day, scope and standing stay with the decision, even across a matching reread. Taps still decide how it stands. The page row gives the wording id in `wording`. The detail gives the earlier sentences in `previous`, oldest first. The tool `statement_history` shows them too.
- `POST /page/audience` takes `{"id":"share","decision":"preview","all":true}` for a decision marked as a permission. Send `false` with a new id to limit it to its session again. This leaves the sentence untouched. The [limits on sensitive and one-time permissions](decisions.md#permissions) still apply.
- `POST /page/undo` takes the write's id, for example `{"id":"edit"}`. Undoing an audience change restores the previous audience. Undoing a sentence edit reveals the previous sentence. Undoing an addition withdraws the decision.

Neither write waits for a model on the server. Sessions receive the owner's sentence without shortening. The [server's private-value check](server.md) refuses private shapes before storage. The feeder reads the text for names during sync as it does for a note.

## Corrections as test cases

Each correction that counts is a test case. `node evals/cases.ts` makes them from the record: the message, what it answered and what followed, what the memory had made of it without the person's word, which models did, and what the person said. A hash of the message's id puts a case in practice or among the sealed ones.

- Taps and wordings on additions make no cases because the system read no message for them. An active wording on a system reading gives a `reword` case with the system's original sentence and the owner's `wording`. The evaluation treats this case as unsampled. The presence of a decision alone cannot tell whether its words are right, so `--measure` counts this case as untold.
- It prints the practice cases, and of the sealed ones only how many there are of each answer. A failure is named by its kind alone.
- `node evals/cases.ts --measure` reads all messages of the record again with the system as it is now, in memory, and prints how many cases of each side it gets right. It costs what the whole record costs. It goes by the message, so it leaves out a case where another decision of the same message is listed, and says how many. What GitHub shows is not looked up.
- Only the entries that were drawn at random (`sampled`) make a rate, each once, with its interval. The others were picked, so their share says nothing about the list.
- The record itself holds the sealed ones too, as does every tool that shows it. Whoever changes the system gets this command's output and not the record. What a practice message was answering can be the reply to a sealed one.

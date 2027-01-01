# Decisions

A decision is one sentence that stands on its own, with the person's exact words beside it. Its fields say how long it lasts and what it does to earlier ones, and code works out from them what holds.

`lasts` is one of four:

| `lasts` | What it is | What ends it | In what holds |
| --- | --- | --- | --- |
| `standing` | How something is or is to be: a choice, a rule, a permission, a fact or text the person asks to remember | the person choosing otherwise | yes |
| `until` | It holds until an event it names: a hold, a wait, an order of work | that event, or what is due by it; the person's word | yes |
| `once` | An order or a yes for one occasion | nothing: it was never more | no |
| `leaning` | The person thinks aloud | it is taken up, and written as a `standing` decision | no |

- One message can give an order and also settle something, and then has a decision of each.
- A question that only wants an answer settles nothing, also when the session looks into something for it. A remark that something as made is not to their liking settles how it is to be, for everything of its kind.
- Building what was chosen doesn't end the choice. It is marked as in place.
- A hold for which the person named no event is `standing`, so only their word ends it. An `until` that comes without its event is kept as `standing`.
- What an `until` says to do once its event has happened is due from then on: "when the paint is dry, hang the door". It stays listed, marked as due with what shows the event, until the door is shown to hang. It holds nothing back any more.
- When time alone ends a hold, the reader keeps `untilAt` beside `until`. It sees each message's local date, weekday and time in `GROVEMEMORY_TIME_ZONE` (otherwise the computer's zone). "For 20 minutes" runs from the message. "Until Friday" lasts through Friday, and "Friday night" through to 06:00 Saturday, even across a clock change. A particular hour ends the hold at that hour. The time must be after the message.
- At that instant the event counts as happened, even for a hold marked to ask first. Until then silence alone cannot make it stale or prompt a question. A repeat with its own time limit replaces the earlier limit, even if it has already passed. A repeat without a new time at or after the limit starts the usual wait again. If checked evidence shows work is due, the clock does not mark that work done. It follows the usual rules for due work. Waiting for work or a decision, even a release expected tonight, has no time limit.
- Only an `until` without an active time limit goes stale: when for 3 days neither the person nor the session's work has said whether its event has happened, or for one that is due, from the day it came due. A stale one is left out, and counted.

**What a decision does to earlier ones** stands in it as `does`:

| `how` | The earlier one | The new one |
| --- | --- | --- |
| `again` | stays, with the new date, and holds again if it was over | is not listed beside it |
| `narrows` | makes way | is the whole sentence, with the change or more in it |
| `replaces` | makes way | holds instead |
| `ends` | is over | says what ended, and lasts `once` |

- So there is one line for each decision, and its history is the chain behind it.
- `narrows`, `replaces` and `ends` count when the checker says yes, or the third reader does where the checker didn't. When the third can't tell, the earlier one is unsure.
- What replaces or narrows a `standing` decision only `until` an event stands in for it. When that one is off the list, the `standing` one holds again. An order for one occasion never takes its place.
- Saying again what was replaced since, or what was only a `leaning`, is a new choice: it is listed, and what had replaced the earlier one makes way.
- A `leaning` changes nothing.
- An unsure or stale decision is left out of what holds and counted. One that holds sessions back stays, marked to ask the person first: a session that misses a permission asks for it, and one that misses a "don't" goes ahead.
- A past time covers what the person had said by then, however late it was recorded.
- A `retraction` takes back a decision, an evidence or a note written by mistake, at every time. Its text stays in the record: to get rid of that, erase it.

## A rule for a later change

"The vent stays shut." Then, "Whenever the kiln uses gas, the vent stays open." Both hold. When the person switches the kiln to gas, "The vent stays open" takes the place of "The vent stays shut". The new decision has their words from the switch. Its history leads to the rule too.

- A yes to what the session proposed or a pick among options can make the switch. Talking about it, asking about it or leaning to it cannot. The whole condition has to hold, in the project the rule is about.
- "Whenever" stays for another time. "On the first switch" goes off the list with the old choice. Taking the switch back brings back what held before it.
- When all they said was "the tray order depends on the fuel", a change of fuel leaves the order on the list, marked to ask first, with what changed. Nothing else about the kiln is in doubt on that account.
- The checker sees the rule, the change and what is to make way. Where it disagrees the third reader sees them too. When they cannot tell, the earlier choice stays, marked to ask first.
- These rules say how things are to be. Work to do when something happens still goes by `until`.

## Permissions

A permission lets a session act without asking. A yes to a design, a working rule, a hold and a prohibition still reach all relevant sessions. "Yes, delete that" is for one occasion (`once`). "Merge pull requests once checks pass" can be standing. Both the reading and decision keep the mark. Earlier decisions keep their meaning until reread.

A go-ahead can end a wait or replace a prohibition. The earlier decision then stops holding for everyone. Only sessions covered by the permission may act on it.

Only the person's words can grant permission. A session quoting a supposed grant changes nothing. The writer and checker must both find an explicit grant to everyone to share it. In doubt it stays with its session. In Decisions, choose **Permissions** to see the session or "all sessions". Open a listed grant to all sessions, take that back or choose **It's over** to end it. Even a shared permission about money, deletion, publication, releases, keys or access requires other sessions to ask first.

## How they are written

`src/decide.ts` chooses what is read and in which order, and `src/read-message.ts` asks the models. A message is read as soon as it is saved, with what came before it. What the session replies and what the person types next can still change what it settles, so once both are known it is read again, and from then on only this second reading counts. A message already followed by another in an import normally needs one reading. During [a feeder import](reading.md#by-itself), a new message can also get a provisional reading before older decisions are known. The same checker matches its decisions to those of the reading in time order. If the reply is still unknown, the finder's subject is reused and the reply can still give a further reading. Each time:

1. **The finder** picks out the messages that hold something, and says in a few words what.
2. **The writer** writes them, up to 8 messages of one thread and day in one call. It sees the messages, all they answer, the replies, the person's next words, and the 5 nearest decisions of any session for each message, as they stood before it. It also sees the standing rules for later changes and the choices they point to, following replacements. Where a rule points to no current choice, the writer sees the open choices in its scope too. When its sentence leaves something open, it gets the session's whole day and writes again.
3. The same call says how long each lasts, which projects it is about, whether it holds sessions back, and what it does to an earlier one.
4. **The checker,** of another family, reads each `standing` sentence that holds nothing back. One that was only a step in the work, such as starting or filing something, becomes `once`. It also reads each `again`: when the new sentence says all of the earlier one and more, it becomes `narrows`, so that the fuller one is listed. Both are its word alone.
5. **The checker also reads** each `narrows`, `replaces` and `ends` that the writer gave, and the third reader where they differ, as above.

- `words` and `accepted` are kept only as they stand in the message and in what it answered. Quotation the model got wrong is replaced by the whole message.
- A project counts when sessions of the record worked in it. Any other name is dropped, and a decision with none is about something unknown: it is listed and counted.
- What was read from a message is saved as one `reading` first. So no reading is paid for twice, and a run that stopped goes on from there.
- The items of a first reading stay in the record, and `src/readings.ts` leaves them out of all that is listed and counted. The checker says which decision of the second reading stands for which of the first, and that is kept as `was`. What another session, the evidence or a tap did to the first is then done to the one that stands for it. A decision that none stands for was not decided after all.
- A [manual reading](reading.md#reading-chosen-messages-again) lists the readings it replaces in `replaces`. Its decisions have the new reading's id as their stem. References follow `was` through successive readings. When both ends of a link still mean the same thing, a confirmed relationship and its checks stand even if the writer proposes a different relationship. A different relationship can replace an unchecked or rejected one. A decision with no match stops counting.
- What fails in a call with several messages is tried again one by one, before anything said later is written.
- When two runs read one message, the first reading is kept. The other run leaves the rest of what it wrote with it to the next run.
- Parts of sessions that went on side by side are written at once. One that began after another ended waits for it.

The finder is `openai/gpt-6-luna`, the writer `google/gemini-3.8-flash`, the checker `anthropic/claude-haiku-5.5` and the third reader `anthropic/claude-sonnet-5.6`. `GROVEMEMORY_WRITER` names another writer, which must be of another family than the checker.

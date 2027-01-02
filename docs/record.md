# The record

The record is what everything else is worked out from: dated Markdown, one file for each item.

The record takes `receivedAt` after redaction, just before claiming the id. A slow redaction can finish after a faster add without slipping behind a cursor issued between them. A retry uses the time of the first claim.

`GROVEMEMORY_DIR` names the folder, by its full path. Back up or move it whole. **One computer for one server.** The random id in this folder travels with the record. When [moving to another computer](deploy.md#moving-to-another-computer), switch off the old feeder first.

Use dedicated folders for the record, events and search index. On this computer the programs create folders with mode `0700` and files with mode `0600`. At startup the feeder removes wider permissions throughout those three folders, following a symbolic link to a configured folder but skipping links inside it.

```
items/2031-04-02/<id>.md   one item, in the folder of the UTC day it was received
ids/<id>                   when that id was first received, so it is refused on any later day
sentences/<id>             on the server, the SHA-256 digest of an addition or wording before its first replacement, erased with the item
record-id                  random UUID made when the feeder first claims a server
redaction-key              tells whether the redaction key is the one this record was made with
redone/writing-<uuid>      permission to keep cached items, revoked by overlapping writers
redone/pending-<uuid>      an item was replaced and its generation still needs publishing
redone/current             one random value changed by each replacement so other readers refresh on the next lookup or scan
changing/<uuid>            locked while a local writer replaces or removes an item
erased/<id>                that an item was erased, so that it doesn't come back; empty
tmp/                       files being written; never read
feeding                    held by the one feeder that may run; empty
holding.db                 standing decisions and past search inputs, safe to delete
making                     held by the one process that makes holding.db for the hook; empty
```

A decision and its entry in a `reading` can carry `untilAt` beside `until`. It is the UTC instant to the millisecond when a [time limit](decisions.md) expires. A wait for an event such as a planned release keeps only the event. Older items stay as written and the reader does not revisit them for this field.

A decision and its entry in a `reading` can carry `permission` with two booleans. `all` records whether the person gave permission to all sessions. `sensitive` means other sessions must ask first even when `all` is true. A one-time permission stays with its session. Older items without the mark keep their meaning until reread.

A reading and its decisions carry `lowStakes: true` only when the writer and an independent checker both explicitly say missing that decision would be easy and inexpensive to undo. An absent answer gives no permission to [hold it back](score.md#random-comparison).

**`holding.db`** is made of the items alone. Whatever adds or changes an item through `openRecord` says so there before it writes, and makes it again afterwards, in the background and for at most half of its time. A decision run and a batch of script withdrawals each wait for their background updates to finish before returning. Until then the hook leaves out each decision that the new item may have ended, so it can lack the newest and never gives one that is over. When a process stops before it is done, or the file is missing, the next session's start has it made in a process of its own. The file keeps the times when a wait goes stale or a time limit expires. Hooks, the page and session tools see the change without a new message. In a copy of the record that was made while something was written, delete it. SQLite's `user_version` numbers the table layout. Raise it when the layout changes. A different layout or a change to the code that makes the file has it made again. Run one version of this code for all that write the record.

The `past` table in `holding.db` keeps batches of redacted search inputs and the names and metadata of the files they came from. These inputs include message ids with readings, sessions with recorded messages, sources of private permissions, session copies and the data for marking decisions that no longer hold. The table omits message bodies, reply text, extract text and spending details. Each batch has a checksum. Search reads added files, combines them with the saved inputs in file order and checks every file's metadata before using the result. If a writer publishes more items during this check, search checks the metadata again and opens only the additional files. After three such races, search uses the fourth listing and leaves later additions for the next request. Replacements and removals leave empty notices in `changing` while they run. The writer holds an exclusive SQLite lock on its notice through the operation. Before relying on the fourth listing, search removes only notices it can read-lock. The system releases locks even if the writer exits unexpectedly. A change to that directory or an outstanding notice prevents using a snapshot across another race. The session CLI checks file metadata while loading the tools and saves additions while answering. It resolves decision marks only when a result could carry one. Search saves the new batch when it can. In a read-only folder it reads the additions again on the next call. A changed or missing file or a missing, obsolete or damaged copy requires a complete read. In the transaction that saves the rebuilt copy, search checks that every file it read still has the same metadata. Items added during the read are picked up by the next search. If an item cannot be read, search reports a permission check error. Search resolves the caller's audience, agent messages, aliases and deadlines at lookup time.

Only files named for an item id in a day folder are read. Other files, including backups and conflict copies with extra suffixes, are counted in feeder health without their names. A damaged file or one whose id or day disagrees with its path is skipped. The feeder reports its id once per run in health, without its contents. It tries the file again on later scans. Redacting again counts each skipped item as a `SkippedItem` failure. Export and evaluation commands require a complete record and stop before writing documents or showing or scoring cases if an item was skipped.

The frontmatter has `version: 1`. Older files without it also mean version 1. A higher version, an unknown kind or an extra field even inside another field means a newer program wrote it. Restart or update the feeder. The file stays in place through redaction and sync. To erase a skipped file give its exact id. Only readable items can tell the memory what they were made from.

An item is frontmatter, a blank line, then its text exactly as given. A decision:

```text
---
version: 1
id: m-paint-d1
kind: decision
saidAt: 2031-04-01T09:00:00.000Z
message: m-paint
words: yes, green
accepted: Shall I paint the shed door green?
lasts: standing
holdsBack: false
applies:
  - shed
does: []
receivedAt: 2031-04-02T07:30:00.000Z
---

The shed door is green.
```

What a decision says beside its sentence is in [decisions.md](decisions.md).

## Sentences from the owner

The [page routes](corrections.md#writing-a-decision) append one item each through `MemoryRecord.add`. An `addition` holds the owner's text and `applies`, either everywhere or one project. It is its own source and decision, with no session message to read. A `wording` names the decision in `of` and holds either the new sentence or an audience change. An audience change has empty text and a boolean `permissionAll`. The latest active change of each kind supplies the sentence and audience independently. Neither changes an earlier file. Undo appends a `retraction` naming that write. Both kinds sync from the server and go through message redaction on the feeder.

An addition can be erased by its id. Local erasure waits for the hook writer in that process to finish updating `holding.db`. A wording is erased with the decision it names, including when that decision came from a message.

## Erasing

`GROVEMEMORY_DIR=<folder> grovememory erase <id>` erases one message or note for good, with everything that was read from it: its readings and decisions, and what was said of those. Set `GROVEMEMORY_INDEX_DIR` and `GROVEMEMORY_BRIEF_DIR` as for the tools, so that it clears the search index and the briefs at once too. The feeder has the server do the same. Erasing a message here or applying its erasure from the server also clears its [local session history entry](privacy.md#local-session-history).

**A copy of the record on another computer, or a restored backup, still has what was erased since it was made.** When a feeder there syncs that copy with the same server, the server refuses the item and names its record. When that is the copy's own, the feeder erases the item there too, with all that was made from it, from the search index, the briefs and the saved search words. Without a server, or while nothing syncs it, it stays: run the same command with the same id there, or delete the folder.

- Set `GROVEMEMORY_USAGE_DIR` to the same private folder as the tools and feeder to erase saved search words too. All searches lose their words, since even a search with no matches can quote the message. The events keep their ids and scores.
- **The id** of a message or note is the name of its file: `grep -rl "<words of it>" <folder>/items`. The id of a decision, as the tools give it, stands for the message it was read from.
- **It doesn't come back.** `erased/<id>` stays, with nothing in it, here and on the server. Both refuse that id, and whatever is made from it, from then on. The feeder leaves the message in its log, and the hook doesn't tell it. An id is made of the log's own row number or at random, so it says nothing of the text.
- **A stop halfway is made up for:** in the record by the feeder's next run, on the server at its next start or the feeder's next round, and in the search index by the next search. Or run the command again.
- **What stays:** decisions from other messages, also when they changed the erased one or were changed by it, and may say some of it again. The command names them, and each can be erased too. A reply of the agent that repeats it stays with the message after it.
- A cursor from before is refused once, and the agent reads `what_holds` again.

## What can still be restored

What was erased can still be restored from some places, for a time:

| Where | How long |
| --- | --- |
| The server's own copy, in a Durable Object | 30 days: Cloudflare can [restore its database](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api) to any point of them. Only code that is deployed to the account can |
| The server's bucket | Not at all: [deleting is irreversible](https://developers.cloudflare.com/r2/objects/delete-objects/) |
| The search index on the server and in its bucket | About 5 minutes, until GroveIndex has written its files without it |
| The agent's logs, and what other sessions heard | As long as the agent keeps them. They are not GroveMemory's |
| A copy of the record on another computer | Until it [syncs with the server](#erasing), or the item is erased there |
| Backups of these folders, and the disk itself | As long as you keep the backups, and until the disk writes over the place |

## Session extracts

An [extract](logs.md#after-a-delivery) has at most 4,000 UTF-16 code units of text. Its session and first action time identify the stretch. `saidAt` and `until` give the first and last action times. `decisions` and `messages` link it to what the session heard or the draw selected, including the messages behind decisions. It stays in the record indefinitely, even after the transcript expires. Erasing any linked message or decision removes it locally and from the synced server record. The hook, tools and search do not use its text. The blind judge and the owner's Today checks use the work after removing identifiers and references to delivery.

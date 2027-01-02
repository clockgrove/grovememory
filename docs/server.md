# The server

`src/worker.ts` serves the same tools to every session of one person, as one Cloudflare Worker. It runs on this machine with `wrangler dev`, and [one command](deploy.md) deploys it.

**One computer for one server.** Only the feeder of that computer's record should have the write key. [Move the folders together](deploy.md#moving-to-another-computer) to change computers.

**The sessions' key can also add notes** through `add_note` on `/mcp`. Keep it private: nothing limits how many notes it can add, and each one can cost a model call on the computer, until the keys are replaced. To replace it, follow [the deployment guide](deploy.md) with the same settings folder, Cloudflare token and any original subdomain option. Run `grovememory deploy --owner <email address> --new-keys`. This replaces the feeder and index keys too. Update any `GROVEMEMORY_SERVER_KEY` override, restart the feeder and reconnect sessions with the new `session-key`.

| Route | Key | What it does |
| --- | --- | --- |
| `/mcp` | any | The tools, over streamable HTTP |
| `PUT /v1/items/<id>` | one that writes | Takes in an item's Markdown file: `201` when it is new, `200` when its id was there, `409` when that is another kind of item or its stored file cannot be read, `410` with the record's id in `GroveMemory-Record` when it was erased, `422` when something private is in it |
| `DELETE /v1/items/<id>` | one that writes | [Erases](record.md#erasing) the item with all that was made from it: `204`, also when it wasn't there |
| `GET /v1/items/<id>` | one that writes | The item as Markdown, with a version when the feeder sends `GroveMemory-Skipped` |
| `GET /v1/items?since=<receivedAt>` | one that writes | The id, kind, hash and time of each item received after that time, or of all. With the feeder's `GroveMemory-Skipped` header the answer wraps this list in `items` and includes `skipped`, all unreadable ids and their reasons |
| `GET /v1/files?since=<day>` | one that writes | The etag of each file under `events/`, `daily/` and `control/`, of those days or of all |
| `GET /v1/files/record-id` | one that writes | The record id or `unclaimed` |
| `PUT /v1/files/record-id` | one that writes | Stores a random UUID only if absent and returns the winning id |
| `PUT /v1/files/<path>` | one that writes | Takes in a daily event file from hook, feeder, page or local server, a summary, `control/keep.txt` or `control/off`. `GET` gives a file of events, and `DELETE` is for `control/off` |
| `POST /v1/sessions` | one that writes | Reports connected ids, applied revisions and daily spending and judging limits when set. Returns the saved switches |
| `/v1/changes` | one that writes | A WebSocket that says `changed` when a note, a tap, the switch or an answer of a tool changed something. It can also carry live searches to the matching feeder as described below |
| `GET /v1/digest?day=<day>` | any | [A day in a few lines of text](#the-digest) |
| `GET /v1/search` | one that writes | How the search index does: whether it is behind, how many texts it refused, where its server runs, whether that is the deployed version, and when and why an update of it was given up. `503` while it is down |
| `/healthz` | none, or any | `200` when the Worker has its keys, and with a key only when the record can be read without skipping an item. Tools and sync still serve readable items. Else `503`. Without a key the Durable Object is not woken |
| `/`, `/page/*` | none | [The web app](page.md), for whoever [signs in](page.md#signing-in) as the owner |
| anything else, or anything wrong with the key |  | The same empty `401` |

After [installing from source](../CONTRIBUTING.md#install-from-source), make a key for what sends the items and one for the sessions in `wrangler dev`. From the repository, set `GROVEMEMORY_CONFIG_DIR` to a new empty private test folder outside it. The server gets the entries, which have only its hash. Taking an entry out ends that key.

```sh
umask 077
folder="${GROVEMEMORY_CONFIG_DIR:?}"
pnpm exec gidx keys new --scope write --label feeder > "$folder/feeder.json"
pnpm exec gidx keys new --label laptop > "$folder/laptop.json"
jq -sc '"GROVEMEMORY_KEYS=\(map(.entry) | tojson)"' -r "$folder/feeder.json" "$folder/laptop.json" > "$folder/.env"
jq -r .secret "$folder/laptop.json" > "$folder/session-key"
pnpm exec wrangler dev --enable-containers=false --env-file "$folder/.env"
```

In the shell running Antigravity CLI, Claude Code, Codex or GitHub Copilot CLI, set `GROVEMEMORY_SERVER=http://localhost:8787` and follow [the session instructions](tools.md).

- The bucket has the record as above under `record/`, without `redaction-key`, the events under `events/`, their summaries under `daily/`, owner-only judge checks under `checks/` and weekly draw reservations under `check-draws/`, the words that `keep.txt` lists in `control/keep.txt`, and `control/off` while the owner has it switched off. One Durable Object holds the record except for spending items and session extracts in memory and is the only one that writes. Its own database has a copy of the files, so that a start needs only the list of what is in the bucket. The copy can be deleted.
- An item keeps its id and gets the time that this record received it, in the order it came. So a cursor is of one record, and `since` is a time from this one.
- What arrives was redacted where it was typed. Credentials and identifiers are looked for again, by their shape alone, with no key and no model. An item that has one is refused and written down as `item_refused`, unless `control/keep.txt` lists it. Names are not looked for: in a session's note or an owner's [page submission](corrections.md) they stand until the feeder has read it.
- An item sent again with other content takes the place of the one here and keeps its time, so what is redacted again where it came from is redacted here too. The old text is gone from the bucket and the copy. On Cloudflare the copy is in a database that can be restored to any point of the last 30 days, and the old text with it.
- While `control/off` is in the bucket, every tool answers only that the memory is off, and saves nothing. Items still come in.
- Each write of events is a file of its own, `events/<day>/server-<time>.ndjson`, because R2 cannot add to one. `Usage.events()` reads them as it does any other.
- **Logs:** `observability` in `wrangler.jsonc` keeps what the Worker and the index's server write themselves, and no [invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs), which would have each request's address and headers. The Worker writes only what kind of failure it was and [how each call to the index's server went](#how-the-index-does), and that server [a line for each request](https://github.com/clockgrove/groveindex/blob/v1.9.1/docs/operations.md#logs) without what was asked or found. Cloudflare keeps both for 7 days at most.
- `show: brief` says that it is not there. So does `search_memory` here, without [its index](#search-on-the-server).

## Record capacity

Open **Settings → Server record** to see the loaded item count against an estimate of **40,000 items**, or about **10,000 messages** if each has one reading, one decision and one piece of evidence. Settings warns at **30,000 items**. The server keeps accepting items past the estimate. Longer text, more decisions per message or a busy server can exhaust memory sooner.

Session extracts sync normally. The server caches only their paths and receipt times, reading the bodies on demand for sync and erasure. They do not count toward the loaded item total.

Run `node --expose-gc scripts/record-heap.ts` to measure the heap retained after collection. With 12,000 invented items split equally over those four kinds, including the record's paths and cached sync hashes, Node 26 used about **1.17 kB per item**. At that rate 40,000 items take about 47 MB. We budget 60 MB at the script's ceiling of 1.5 kB per item, leaving about 68 MB of the Durable Object's 128 MB for the runtime, bucket listings, temporary copies and requests. This is a planning estimate from V8 on one machine. Settings counts items and cannot measure the live heap.

## Search on the server

GroveIndex's own server has the index. It runs beside the Worker as [its guide](https://github.com/clockgrove/groveindex/blob/v1.9.1/docs/deploy.md#in-your-own-worker) describes: the published image in a Container that is always on, looked after by GroveIndex's two Durable Objects, with a copy of the index in a bucket of its own. `groveindex/Dockerfile` names the image by its digest, which goes with the version of the package. It is GroveIndex's image for text alone, with the text model and the reranker inside. `SERVER_SIZE` in `wrangler.jsonc` is its size.

- **Only the Worker's own code reaches it.** No route passes a request on to it, whatever the key.
- **The record is what counts.** `src/server-search.ts` compares it with what the index has and puts right what differs: up to 63 texts at a step, one step after another. It does so when an item comes in, is said or is replaced, and when a search finds another number of texts in the index than the record has. So an index that was lost or emptied is made again from `record/` alone.
- **What is replaced or taken back is removed,** not only written over. GroveIndex then writes its files again without it, there and in the bucket, which takes some minutes.
- **Nothing waits for the index.** While it starts or is down, `search_memory` says so in one line, and all else works. A step that fails is tried again after as long as it has been failing. While the index lacks something, an answer says that it can miss what came last.
- **A text that GroveIndex refuses holds up no other.** It is left out, and tried again when it changes, when the index was lost or after a deploy. `GET /v1/search` has how many there are as `refused`, and so do the page's settings.
- It finds the same as [search on the computer](search.md), with the same text models and the same reranker. It takes the texts as Markdown with every sign escaped, as GroveIndex's server reads plain text in a Linux sandbox alone, and Markdown also where none can start.
- To build it anew, give `GROVEINDEX_COPY` in `wrangler.jsonc` another path in the bucket and set the server up again. A search after that fills it. Delete the old path in the dashboard.

`pnpm test:worker` tests it with a GroveIndex server from the npm package in place of the Container, as `wrangler dev` runs a Container only with Docker. On two processors, 10,100 short messages were in the index less than ten minutes after the first came in, and a search of them then took 0.3 seconds.

## How the index does

`grovememory index-log` reads back from Cloudflare how the Worker's calls to the index's server went: how many there were and how long they took, each save of more than 15 seconds, each error with its code, such as `unavailable` or `store_locked`, and the restarts of the server.

```sh
grovememory index-log --from 2030-01-31T08:00 --to 2030-02-01T08:00
```

- Without times it takes the last 24 hours. A period has 7 days at most, as long as Cloudflare keeps the lines. A new line takes up to a minute to be there.
- It needs `CLOUDFLARE_API_TOKEN` with the account's permission **Workers Observability: Read**, which the token for [setting the server up](deploy.md) does not have. Make another token with that one alone. Set `CLOUDFLARE_ACCOUNT_ID` too if it asks for it.
- Each line in the log has the time, the operation, the status, the error's code, how long the Worker waited, GroveIndex's `Server-Timing` with its stages, and the request id. The server's own line for the request has the same id. No line has a text, a name or a query.
- A restart is seen in the next `status` that the Worker asks for, at each step and each search, as GroveIndex counts there how often its server stopped by itself. One before the period's first `status` is not counted. Why it stopped is in the same log, as `The server stopped`.

## The digest

`GET /v1/digest?day=2031-04-02` answers with a day in plain text, for a phone:

```text
GroveMemory, 2031-04-02
Repeated decisions: 1 of 84 messages (1.2 per 100, before 4.1)
Reminders used: 4 of 20 given
Reading $1.00, judging $0.25
Failed: decisions, TimeoutError, 2 times
To review: 3
https://<the server>/
```

- Without `day` it is yesterday, since what models judge of a day is judged once it is over. A number out of nothing is left out. What waits for a tap is as of now, and so is the line that comes when the feeder is not heard of, is behind, or the memory is off.
- On days with reading or judging charges it shows both amounts separately. Judging includes sessions and historical corrections. Paid hook lookups are separate from both.
- It has counts, steps and kinds of failure, and no message, decision, session or project.
- **Any key may read it.** A session's key opens `/mcp`, which gives the decisions themselves, so the digest tells it nothing more. And whatever sends the digest on then needs no key that can write.

## In step with the server

`src/feed.ts` does it when `GROVEMEMORY_SERVER` has the server's address and `server-key` or `GROVEMEMORY_SERVER_KEY` a key that writes. Without an address nothing goes to a server. It has to be `https`, unless it is this machine.

Before sending changes or applying any here, the feeder checks the `GroveMemory-Record` header of the files listing, or reads the id alone on a send without a listing. A different or missing local id stops the feeder and closes its connection to the server. Check the server address and the record folder. Use a separate server for a separate record.

At first sync the feeder saves a random id in `record-id` here and claims `record/record-id` in the bucket. A server with no id adopts its existing feeder automatically. GitHub event days have the same ids on every computer watching that repository, so they do not count. When the server holds other readable items from a feeder, at least one of their ids must be known here, including erased items. Otherwise the first feeder claims it. Update both the Worker and the feeder for this protection. Older versions can still sync without checking ownership.

On this computer Node waits up to 2.5 seconds per address before trying the next, so a slow connection doesn't look like an outage.

- The computer reports its connected sessions on each receiving round when `GET /v1/files` advertises `GroveMemory-Sessions`. When the response also advertises `GroveMemory-Judging`, the feeder includes `judgingLimit` in the report. The Worker keeps the list, both daily limits and switches in `control/sessions.json`. Only the computer supplies the list. The signed-in owner's `POST /page/session` can change only a listed id. Each change wakes the feeder. It saves the change locally before acknowledging its revision. A missed change waits for reconnection.
- The session command sends its id in `GroveMemory-Session`. The Worker logs valid session ids on tool and search events. Missing or malformed ids leave the events anonymous. While switched off, identified calls get the same answer as during a global pause. This is a preference for cooperating clients. A shared key still works for standalone callers without a session id.
- It goes on beside the saving and the reading, so a server that is down holds up neither. It is tried again as they are.
- **Nothing is noted down of what was sent.** The server lists an item summary (id, kind, hash and receipt time) for each item, and what is missing there or differs is sent (except spending), in the order it was received. So a stop at any moment loses nothing, and an item redacted again takes the old one's place.
- **An item is sent as soon as it is in the record,** whichever program added it, except for `spending`. The computer keeps those items locally. The events and daily summaries still go to the server for the page and digest. Older spending files remain available for sync, direct reads and erasure. The server keeps only their paths and receipt times in the record cache.
- **The server says at once when something was said to it.** The feeder holds a WebSocket open at `/v1/changes`, and hears there that something changed. That starts a round that receives changes as well as sending them. So does each new connection, a saved message, a reading or a change in the settings' folder. A local record change alone can start a send-only round after the first comparison.
- **A receiving round** takes in the notes, additions, wordings, corrections and retractions that were said there, reads them for names as it does a message, and sends them back without. The next reading step uses them. A note or a sentence the owner wrote can cost a model call here.
- With usage enabled the feeder opts in with `GroveMemory-Searches: <record-id>` on that connection. Only a write key and the matching claimed id get live JSON messages with `search`, `at` and the unredacted `words`. Treat the write key as access to live searches. The Worker tries one live connection once, even if two overlap. It drops the words if delivery fails or the feeder is away. It never stores them or replays them on reconnect. The feeder [redacts and keeps them locally](usage.md). Only event metadata goes in the bucket. For the owner's Activity feed, a same-origin `POST /page/previews` asks for up to 50 search UUIDs. The Worker sends `request` and `ids` to a subscribed feeder, accepting a matching `request` and ordered redacted `words` only on that socket while the request is open.
- With `GROVEMEMORY_USAGE_DIR` a receiving round then takes in the server's events too and sends the events and summaries that changed. Before sending, an ordinary round sums up today in the owner's time zone. It also sums up yesterday if there are events or a saved summary for that day.
- The feeder sends versioned Markdown when the server returns the extended listing with skipped ids. For an older server that returns an array, uploads omit the version. The Worker accepts either format and stores versioned files.
- **A failed item does not stop a round.** A lost connection ends the round for retry. The feeder continues fetching and sending the rest and tries the skipped download again on the next round. Before replacing a different copy the feeder checks that it can read that copy. For a newer item it says to restart or update the feeder.
- **The connection shows that the feeder runs.** It asks for an answer every 30 seconds. After a minute without one it takes the connection for lost and makes another, and after a minute without a question the page says "Not syncing". One that ends after it had worked is made again at once, and then tried as everything else is.
- **An open connection costs next to nothing.** Cloudflare [bills one request](https://developers.cloudflare.com/durable-objects/platform/pricing/) for making it. It bills none for what the server says on it, nor for the questions, which are [answered while the Durable Object sleeps](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), and no time while it sleeps.
- **What was [erased](record.md#erasing) here** is erased there, before anything else is sent. When the server answers `410` for an item with this record's id, it was erased from there, and the feeder erases it here too. Any other `410` is a refusal like the others, and nothing is erased.
- **The switch:** the side that changed since both had the same sets the other. From the page it reaches the hook at once.
- **At its start and on each new day all is compared.** A synced item that the server had and lost, or a message or decision there that is not here, appears on the page as a difference between the records. Only a full comparison without a difference clears it. What was lost is sent again. After a start it can't tell what was lost from what was never sent.
- The page describes a refused update in words based on the server's status. An update still waiting after a refusal keeps the outage open. It is tried again when it or a word list changes, and when all is compared.

A first import of 5,000 items of 200 characters into `wrangler dev` on one machine took 2 minutes and 15 seconds, one after another. It was killed after 1,997 of them, and the next start sent the other 3,003. Comparing all 5,000 took 0.7 seconds, and a round with nothing new 0.1.

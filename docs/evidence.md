# Evidence

What shows that a decision has run its course: the rest of its session, and GitHub.

`src/evidence.ts`. The person rarely says that an event has happened: the work got done. A model reads each day of a session once it is over, with the decisions of that session that are still open, and says what the day shows:

- of an `until`: its event has happened, or has not. The checker sees the day from just before the entry that is named. It answers whether the event has happened, and if so whether that ends the decision or leaves something to do, which is then due. The third reader decides where the checker finds that it has not happened, or can't tell. For one that is due, the question from then on is whether what it says to do is done, and only a yes takes it off the list.
- of a `leaning`: the session went by it and the person let that stand. It is then written as a `standing` decision that replaces the leaning, and what the leaning was to do to earlier ones is checked and counts.
- of a `standing` one, on the day it was made: it is in place.

Without an entry after the decision that shows it, nothing has happened. What a session wrote counts from when it wrote it, not from when the person answered, and the person's later word outweighs it. A session's own words are enough, and the history says so.

`src/events.ts`. Most decisions wait for work, and nobody types that it is done. So for each `until` that is still listed, a model reads what GitHub has of each day that is over, in the decision's repositories: what was merged, closed, opened again and released, with its time and any trusted title. The model gets what was done. With each decision it sees the person's words and the session's reply, which often has the number of what was filed. It names the one that shows this very event, and the checker and the third reader decide as above.

- What happened is evidence and no ending. Where the third reader says no or can't tell, the decision stays as it was.
- A pull request that was closed without merging, and an issue that was closed as not planned or a duplicate, end nothing and are not shown to a model. Neither does what was opened again before the day was read.
- An issue that was opened again later isn't done any more: what it had ended or made due waits again. The same read shows that, so it is seen on the days that are asked for anyway. Once nothing waits for a repository, nobody asks.
- A decision's repositories are those of the projects it is about and those it names, also by a former name. One about something unknown or everything goes by where its message was typed and where that session worked most.
- `src/github.ts` asks through `gh`, with the person's own sign-in, and only reads. The addresses come from the logs, and [a repository counts](#which-repositories-count) only when that sign-in can push to it. The branch of a merge is given too, since work in a side branch is not in the project yet. A project is left out when the logs also have its name for another repository, for one that GitHub doesn't show, or for a folder without an address on GitHub. Nothing of a decision or a message is sent.
- The reader pages through GitHub search and releases and checks actors as needed. It is kept as an `events` item, also when nothing happened, and never asked for again, not even when the repository is renamed. A day that can't be saved is counted as failed, and the later ones go on. These reads use the GraphQL and REST hourly limits.
- Titles, tags and addresses are redacted like messages before they are saved, but the models that read what happened can still see [names that get through](redaction.md).
- Without an answer from GitHub nothing ends. That repository is left until the next try, and a later run asks again.
- What ended a decision or made it due is kept with its time and link, and its history shows both.

## Which repositories count

New events are read only in a repository that the person's own `gh` sign-in can push to, by an answer from GitHub that is a day old at most. One that they can only read never counts, however its name came into a log or a message: nothing of it is read or saved.

- The first round of each day (UTC) asks about the repositories that a decision waits for. The answer, yes or no, is kept as an `access` item. A repository that GitHub doesn't show is a no.
- **What was read counts by the answer in force then.** What was read under a yes keeps its effect when a later answer is no, when the repository is gone and when GitHub gives no answer.
- Evidence with no answer before it goes by the first one after it. A repository that showed something is asked about once for that. Until GitHub answers the evidence counts, and it stops counting only when that answer is no. The decision then waits again.
- A failed call is no answer. After one the feeder asks about that repository again only once as much time has passed since the last try as it had been failing by then, and from the start on a new day.
- What a session's own words show doesn't depend on this.

## Who can supply evidence

These rules hold inside a repository that counts.

Nothing an outsider or an unidentified person writes or does in public counts as evidence. The reader checks the repository, author, last title change and closing, reopening or merging actor before constructing an event. An unchanged title belongs to the author. Otherwise GitHub must show the last rename and its new title must match. A published release needs a trusted author. GitHub [limits release creation and edits](https://docs.github.com/en/rest/releases/releases) to people or apps with write access, including edits that publish a draft. Publication determines the day, even if the title was edited later.

To trust a participant, the reader needs GitHub to identify them as the owner, an organization member, a collaborator or a bot the owner names. For people the reader checks the repository owner and GitHub's author association. It also asks GraphQL whether each user belongs to the organization that owns the repository. This covers people who rename, close, reopen or merge someone else's work or publish a release. Only people these checks cannot confirm need REST collaborator or membership lookups.

To allow a bot, put its GitHub login on a line of its own in `$GROVEMEMORY_CONFIG_DIR/github-bots.txt` (see [settings](settings.md)). For example, put `dependabot[bot]` on one line and the login of your Pendulum installation on another. The reader ignores case and an optional trailing `[bot]`, so `dependabot` also works. Blank lines and lines starting with `#` are ignored. The reader checks this list for each repository day it reads. A missing or empty file allows no bots. GitHub can report a bot as `Bot` or as a user whose login ends in `[bot]`.

When a named bot closes, reopens or merges an item, the reader keeps the kind of event, number and time even if it cannot verify the title. It saves the title only if an owner, member, collaborator or named bot opened the item and the last title change also passes the checks above. A named bot repeating an outsider's title on the outsider's issue cannot bring those words into memory. For human actions, missing attribution still drops the whole event. An unnamed bot's action or release is discarded before the model that looks for private names sees it.

A permission denial leaves the corresponding check unconfirmed and other events can still count. A rate limit or an unavailable service leaves the day for another try. [Message capture](logs.md#projects-and-github) continues under the available name.

## Where outside text enters

- `src/github.ts` reads current repository names and ids for projects found in logs, and filters the public activity above. Only the filtered events reach `src/events.ts`. The hook, tools and page read the record. `src/view.ts` builds evidence links from saved events.
- The private server in `src/worker.ts` takes record writes from the authenticated feeder, owner changes through `src/page.ts` and session notes through `src/mcp.ts`. In `src/sync.ts` only additions, corrections, retractions, wording and notes can come back as new items. Their ids and kinds must match the listing, and the record redacts them. Control files and usage reports supply settings and counts. Search in `src/hits.ts` uses indexed record material.
- `src/models.ts` receives answers to requests for names, decision readings, summaries, comparisons, evidence, actions, relevance and export wording. The callers in `names.ts`, `read-message.ts`, `brief.ts`, `doubt.ts`, `evidence.ts`, `events.ts`, `acted.ts`, `relevance.ts` and `export-text.ts` use structured answers or choices over supplied material. The models have no public search tool. An answer can select a supplied event but cannot add a GitHub event or its link.

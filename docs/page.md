# The web app, view by view

Start with [the web app](web-app.md) for what it is and how to install it. This page describes each view.

| View | Shows |
| --- | --- |
| Today | The number waiting, any ongoing outage and one decision at a time. Open an outage for the time and advice. |
| Decisions | Search, inspect, correct and add decisions |
| Score | How much the memory helps, the cases behind it and weekly scores |
| Activity | What sessions were told, what they named and what went wrong |
| Settings | Pause the memory, switch individual sessions and see costs |

- Open a decision to read Said, Answering or Agreed to with Markdown formatting. Lists of decisions and Activity previews show the words alone. HTML stays literal, images show their descriptions or the original text if undescribed and only HTTP and HTTPS links open. Wide code blocks and tables scroll within the quote. Try the harbor map decision in the [local preview with sample data](../CONTRIBUTING.md#preview-the-web-app).
- **To review** are the holds that sessions must ask about first, what readers could not tell, and 1 in 8 of the last week's decisions that hold, drawn by a hash of the id. A one-time decision is not drawn: "Still true" would make it hold again. Only a card answer on a drawn one is saved as `sampled`.
- Days and times are those of the zone that the summaries go by, wherever the owner is. The ranges are whole days of it.
- A decision marked Due waits no more: its event has happened, and what it says to do is still to be done. It opens to what shows that, with the link when that is on GitHub.

## Past sessions on this computer

Run `grovememory past-page` on the computer with [local session history](privacy.md#local-session-history). Open the printed address there. Keep it private. Anyone on this computer with that address can read your sessions, including permission messages hidden from agents. Press Ctrl+C to stop the page and invalidate the address. It listens only on 127.0.0.1 and works without the Cloudflare app.

Search for words to see what you typed, what agents said and what they ran. Results use the ranking and decision marks of `past_find`. Naming a session also shows its latest messages. Both lists of what you typed put the newest message first. Each entry starts with the time and session title or identifier and ends its heading with the entry number you can give an agent. Your messages say “You”. Up to three dimmer lines above a message show what it answers. In results, line breaks become spaces. The preview starts at the beginning unless the first match comes after the first 100 characters. Then it starts with […] and up to 60 characters of whole words before the match. The next search reflects changes to the record. Narrow by exact project name, harness or time in the zone shown. From includes that minute and Before excludes it. Open a result in a new tab to read the full entry and keep going in either direction, beyond the search filters.

Search again to see progress while the store fills. If the history service is stopped, saved entries remain searchable. Run `grovememory service status` to check it.

## Decisions

Decisions opens on **In force**. **Once or idea** collects one-time requests, leanings and uncertain decisions outside that list. **Over** holds the rest. **All** includes every standing. Search the decision, the owner's words, the project or the id. Each count reflects the search and selected project.

Tap the project name to choose Any project, Everywhere or a named project. The picker counts matches for the current standing and search, busiest project first. The address keeps both choices. If a search finds matches only outside the current filters, tap **Show N elsewhere** to keep the search and see them all. Rows show the decision, project, day and any special standing. Timed decisions also show the local deadline with its zone. The old deadline disappears when work is due or you renew a hold at or after expiry without setting a new limit. Open one to see when it was said and, if over, when and why it ended.

Tap a row to read the owner's words, session, history and any limit on how long it holds. "Just once" replaces any time limit with Once. "It holds again" on a one-time request removes that limit. History shows the condition for each related decision that still has one. Expand Answering or Agreed to for the formatted exchange. Select the id at the bottom to copy it. Close or go back to return to the same place.

- Swipe left on a decision in force for "It's over" (`outdated`). In Over or All swipe right on an over decision for "It holds again" (`still true`). Release when the colour changes to save. Undo stays in view for the latest swipe even if the row leaves the list. A failed swipe says "Not saved" on its row. Short or opposite drags, scrolling and gestures from the left edge give no answer. Activity and Settings have no swipes.
- The same choices are in the open decision. One in force also offers "Just once" (`only once`), "Never said it" (`wrong`) and "Edit". Today's cards also offer "Edit".
- Choose Add and say where it holds, everywhere or in one project. Adding returns to In force, switching to Any project or clearing the search if needed to show the new decision. When adding or editing, Save puts the change in the list and Cancel discards the draft. If saving fails, the words stay in the field for another try. Closing the editor while it saves brings it back on failure. Changing an addition after a lost reply takes back the first attempt before saving the new one.

## Score

Open the [memory score](score.md) to see the latest summary. Tap a tree ring or its row for the explanation, up to three examples with decisions you can open, and a way to improve it. Dotted outlines show how far each part is towards 20 cases. Hatching shows points above a limit. With reduced motion the rings appear at once.

Touch the line to read a week. The light area shows the likely range where recorded. Weeks scored out of 60 have their own line without bands. Gaps mark missing weeks. The same readings are in a screen-reader table. The sample page accepts `--data score` for a full score, `first` for a score out of 60, `broken` for a fault and `none` for a new installation.

## Activity

Feed opens first. Tap a delivery for every decision and message, including what was left out for space or relevance. Tap a decision to read it. A check means the session named the item in an answer. The arrow means it was told. A cross means it was left out. Tool batches that gave nothing are absent.

Today's counts cover items told (including named), named, left out and searches. Tap one to filter across days, again to clear. More entries loads the next 50 from the last 30 days. The four decisions told most often over seven calendar days show how often they were told and named. A citation counts once per delivery.

Similarity bars show the [logged score](usage.md) on a zero to one scale. Keyword matches show their raw score beside a bar scaled by dividing the score by one plus the score. A missing score has no bar. The page asks the connected feeder for the displayed searches in one batch as the feed opens. It shows "Searched memory" while waiting and adds "words unavailable" when a redacted preview is missing or the feeder does not answer in time. Older summaries may lack details. Trouble holds the weekly comparison, concerns, citations, recovery and full log. A current failure links there from Feed.

The overview data includes the latest [memory score](score.md) when a recent summary has one. Unopened broken holds stay in Activity even outside the selected dates. Expanding a confirmed case of a session ignoring a decision queues the extract id (the correcting message id for historical cases). The next ordinary page request carries it to the server in `X-Opened-Cases` so that the computer can lift a broken hold's limit after sync.

In Trouble the first sentence gives repeated decisions per 100 messages you wrote in the last seven days, including today. It compares that rate with [before the memory](usage.md#before-there-was-the-memory) when there are messages from then. Below 100 messages this week it says there are too few to tell and leaves out the comparison. Tap the sentence for a daily trend when at least two days have messages.

Each nonempty part starts with its newest three entries. **Show all** gives the total and reveals the rest of that part. Rows are grouped by day. Tap a session's row to open the decision or message behind it.

- **Trouble** shows ongoing outages, failures with unknown recovery and items the memory couldn't save. Failures known only from a daily summary show the day they were last seen. Ongoing outages include advice when needed.
- **What to look at** shows decisions repeated, gone against or still given after they ended, and work done for another session. When the judges couldn't tell, the row says so and counts toward no result.
- **What helped** shows when a session named your decision or message in its answer.
- **Recovered** pairs each resolved outage's start and recovery times.

**Everything** opens the full log, including ordinary deliveries. Choose two, seven or thirty days and filter by issues or errors.

## Settings

**Server record** shows the number of loaded items against the [estimated capacity](server.md#record-capacity). A warning appears from 30,000 items.

**Pause the memory** quiets every session until you turn the memory back on. Each session keeps its own switch setting. The switches line up on the right with the same inset as the labels on the left.

**Sessions** lists only the connections the computer last reported. It shows the recorded title, or the project or part of the session id, and the last known activity. Connect or disconnect a session [on the computer](hook.md). The switch moves once the server saves the change. "Waiting for the computer" means the computer has yet to confirm it. Settings checks again while you keep it open.

**Cost** shows today's total beside the overall limit if set, reading and judging separately, the daily judging limit and the total for the last 30 days including today. The page counts days in the summaries' time zone. Both limits reset at midnight UTC. Open **Details** for costs by step and model, sync progress and server information.

## Answering on Today

A line says whether sessions are waiting, readers were unsure or this is a spot check. The sheet explains why. It shows the decision, the owner's words, project and day. The card fills the space below the collapsed outage and above the buttons. Long text fades at the bottom. Tap "Edit" to edit the decision or tap elsewhere on the card to read the whole exchange in a sheet. Space below the buttons stays free for two rows of 44 px controls, 8 px apart, for Undo and the three reasons. If expanded outages leave too little room, scroll to reach the reasons above the tabs.

- Swipe right, press the right arrow or choose "Still true" to save `still true`. Swipe left, press the left arrow or choose "Not any more" to save `outdated`. Short drags return the card. Vertical scrolling and gestures from the left edge give no answer.
- The next card takes focus immediately and can be answered while the previous answer saves. Below it, "It's over" is selected for a left swipe. "Just once" saves `only once` and "Never said it" saves `wrong`. A change takes back the last correction before saving the new one. Undo returns the previous card.
- "Saving…" lasts until the server answers. If the save fails, the card returns with "Not saved. Please try again." in the place of "Saved". If another answer went through in the meantime, "Previous card" shows its status beside Undo and above its reasons. Trying a different answer first takes back any correction whose response was lost. When nothing waits, "All caught up." appears with today's message and reminder counts when the daily summary is available.
- The default local sample includes all three reasons for asking, one ongoing outage and one recovered outage. Try `--data much` for an overflowing tide table, a 200-character map decision and a long answer about moorings.

## Look

The five views share a bottom bar with a heavier icon for the open view and a count on Today when decisions are waiting. The top line shows the logo, an elephant with leaves for ears, then the view title and the current state. The logo is the icon in a browser tab and on a home screen too. A squirrel, an acorn and a tree stump fill lists with nothing in them. Tap a shortened outage to expand it. Familjen Grotesk is 17 px with 14 px secondary text and bold 26 px titles. Geist Mono sets ids and code. A white ground and cards in light mode become near-black with lighter cards in dark mode. The cards below the first show 8 px each and fade into the ground, and a card is at most 420 px high. Thin lines, soft shadows, 22 px corners and 52 px pill buttons frame the content. Sheets open from the bottom.

The decision starts at 29 px and shrinks one pixel at a time until it fits or reaches 19 px. The owner's words in 18 px italic and the preceding question fade first. If the decision still overflows, it fades too. Up to two cards sit behind it. Dragging turns the card, tints the trailing side green or red, shows the answer over the bottom of the text above the project and day and raises the next card. Keyboard focus outlines the next card. Reduced motion keeps the colours and labels with everything still. Four grey tree rings mark an empty deck, with a green ring for each decision answered this visit, up to eight. The green rings draw in order unless motion is reduced.

## How it runs

`src/page.ts` lists the page routes and handles web Requests and Responses. By default, `createPage` admits nobody. The Worker checks the sign-in with `src/sign-in.ts` before forwarding a page request through the private binding. Inside the Durable Object, the page’s `identify` trusts that check. `src/page-data.ts` works out the data from a `PageStore`, `src/page/style.css` is the look alone, and `src/page/view.js` draws the views with `src/page/deck.js` handling the cards. A Worker imports the files of `src/page/` as text and the three font files as data.

## Signing in

Cloudflare Access asks for a code that it sends to the owner's email address, and then signs a token for each request. `src/sign-in.ts` checks that token itself: its signature by the team's current keys, its application, its team, its time and the address in it. So a mistake in Access opens nothing, and neither does a missing setting. The Worker checks this before calling the memory’s Durable Object. It answers anyone else with a `401`, with a sign-in page at `/` and an empty body elsewhere. Each Worker isolate reuses the team’s public keys for 30 seconds, even for unknown key ids. Malformed tokens, unknown key ids and invalid signatures produce no log line. The Worker logs each kind of [sign-in problem](deploy.md) with settings, verified claims or the key service once per verifier.

| Setting | What it is |
| --- | --- |
| `GROVEMEMORY_OWNER_EMAIL` | The one email address that may see the page |
| `GROVEMEMORY_ACCESS_TEAM` | The team's name in Cloudflare: what stands before `.cloudflareaccess.com` |
| `GROVEMEMORY_ACCESS_AUD` | The Application Audience (AUD) Tag of the Access application: 64 letters and digits |

They are secrets of the Worker, so that a later deploy keeps them. `wrangler dev` has no Access in front and lets nobody in: `src/page-local.ts` shows the page there.

One Access application covers the whole address, and `/mcp`, `/v1/*` and `/healthz` are left public in it, since the Worker checks their keys itself. Cloudflare [lists `workers.dev` addresses and paths](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-a-specific-hostname-custom-domain-or-path) among what Access can protect, and [public paths](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/#make-specific-paths-public) as a setting of one application.

## Checking the judge on Today

Two cards each week ask "Did it go by what you decided?" Swipe right for Yes, left for No, or tap an answer, including Didn't matter. Skip uses a slot without answering. Undo returns the card. These checks never add to notifications.

Weeks start Monday in the summary time zone. The deck samples the last 30 days, one moment each way when available. No agrees with going against the decision or judging that it was never made. Yes agrees with following it. Didn't matter agrees with neither. After 24 answers the deck asks once a week, alternating sides when possible.

Score shows the [random comparison](score.md#random-comparison). Before withholding, it shows weekly volume and whether the two groups came out alike when both heard the decisions. During a run it gives the two counts and rates. A safety stop shows its reason even while judge checks are outstanding.

On Score, Helps says "Judge not reliable yet" until at least 20 of the last 24 answers agree, including a requirement for 12 fresh answers after a model or question change. Once the judge is reliable, Helps still needs its own comparisons. Today shows judge agreement separately, including corrections typed in sessions from the current month of summaries. Those corrections never replace the required cards.

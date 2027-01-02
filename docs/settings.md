# The settings' folder

The [installed CLI](../README.md#quick-start) defaults to `~/.grovememory`. To move a folder, set its variable to an absolute path outside any repository before setup. Direct Node commands from a checkout need explicit paths. The optional packages (`parts/`) and better ordering (`rerank/`, `rerank.json` and `run/`) always stay under `~/.grovememory`.

| Folder | Variable |
| --- | --- |
| briefs | GROVEMEMORY_BRIEF_DIR |
| cache | GROVEMEMORY_CACHE_DIR |
| index | GROVEMEMORY_INDEX_DIR |
| models | GROVEINDEX_MODELS (defaults to the models folder under GROVEINDEX_STATE) |
| record | GROVEMEMORY_DIR |
| record.sessions | [Local session history](privacy.md#local-session-history) follows GROVEMEMORY_DIR with `.sessions` appended |
| settings | GROVEMEMORY_CONFIG_DIR |
| usage | GROVEMEMORY_USAGE_DIR |

`GROVEMEMORY_CONFIG_DIR` names the settings' folder by its full path, outside the record's and any repository:

| File | What it holds |
| --- | --- |
| `ai-gateway-key`, `openrouter-key` | Keys for the models, when they are not in `AI_GATEWAY_API_KEY` and `OPENROUTER_API_KEY` |
| `antigravity-rules.json` | Search permissions that [setup](install.md#antigravity-cli) added with your consent. Uninstall uses this list to remove those rules and then deletes the file. |
| `automatic/` | Run type by session id for automatic decisions. Provisional answers include the log offset and, for Copilot, the start time. The feeder removes entries for missing logs after a complete scan. |
| `comparison/` | Private draw key, pairs already drawn and pending tool batch time. Deleting it loses pending time, creates a new key on next use and allows pairs to be logged again. |
| `comparison/keep` | After benefit is shown, create this file to aim for one held back per week at the next monthly adjustment. Remove it for a new trial. Alone it enables nothing. |
| `comparison/on` | **Off by default.** A session can miss a reminder and need a correction. Only decisions both readers say are safe to miss can wait. Restrictions, owner edits and sensitive decisions always get through the draw. An invalid timestamp records a hook failure. See [what is protected](score.md#random-comparison). |
| `feeder.json` | Search only sets `searchOnly` to `true` and runs `feed --search-only` locally. With decisions, only `autoConnect` set to `true` connects interactive sessions automatically. Setup saves `since` (a UTC timestamp such as `2031-04-01T00:00:00.000Z` or `"all"`) and `limit` (positive USD per UTC day). Edit these values and rerun `grovememory setup` to update the service. A later cutoff keeps existing items. |
| `github-bots.txt` | GitHub bots allowed to add [evidence](evidence.md). Put one login per line. Either `dependabot` or `dependabot[bot]` works. With no file or an empty list, no bot counts. |
| `index-dir` | Full path of the local search index for connected sessions |
| `index-key` | The key by which the Worker reaches the search index's server, written by `scripts/deploy.ts` |
| `index-token` | The value of the token that opens the index's bucket, put there [by hand](deploy.md) |
| `judging-limit` | Dollars per UTC day for session judging, $0.50 by default. Set to 0 to pause judging. An invalid amount pauses judging too. Restart the feeder after editing. Each charge also counts toward `spending-limit`. |
| `judging-spent/` | Session judging charges by UTC day, retained across feeder restarts |
| `keep-found.txt` | Words to keep during redaction, collected by `grovememory words <folder>...` from the names of your repositories and their own packages |
| `keep.txt` | Words and phrases that are never removed, one on each line. Put your own name here if it should stay |
| `key` | The key of the placeholders, made at the first use. Keep a copy: the record takes no item with another one |
| `local-only` | `grovememory take-down` sets this flag so setup ignores `GROVEMEMORY_SERVER` and any previous service address. A successful deploy clears it. |
| `looks/` | With search only, an empty `<session>.search-help` file while a session waits for instructions and `<session>.search-origin` while its log has yet to show whether it is a copy. With decisions on, log positions, waiting and delivered message ids and fingerprints of delivered decisions. No text. |
| `not-mine` | One message opening per line to [leave a script's notes out](reading.md#leaving-a-scripts-notes-out) |
| `off` | The global pause follows the server switch. The hook goes quiet and decision reading pauses. The feeder still screens and saves messages |
| `origins/` | Ancestor ids for copies with logs, used to inherit connection settings |
| `record-dir` | Full path of the local record for connected sessions and `grovememory past-page` |
| `remove.txt` | Words and phrases that are always removed, in any case |
| `server` | Server origin for connected sessions, written by `grovememory deploy` |
| `server-key` | The key for the server, when it is not in `GROVEMEMORY_SERVER_KEY` |
| `server-off` | Is there when the server was off the last time both sides had the same. `src/feed.ts` writes it |
| `session-key` | The sessions' key for the server, written by `scripts/deploy.ts` |
| `sessions/` | Manual on and off switches, written by `src/connect.ts` |
| `spending-limit` | Daily dollar limit from the latest feeder start, or `Infinity` |
| `spent/` | What the feeder and hook were charged each UTC day |
| `switches` | The feeder saves when each session was switched off and back on. Keep this file. Without it, the feeder can import messages from those periods when it restarts. |
| `uninstalled` | Keeps the Claude Code plugin silent until setup succeeds again. If settings have moved, uninstall also writes this flag in `~/.grovememory/settings` for Claude sessions without `GROVEMEMORY_CONFIG_DIR`. Setup clears both copies. |

Only their owner may read the key files.

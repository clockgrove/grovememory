# Bringing the record up to date

`grovememory dream <folder of logs>...` does every step below, in this order, with `GROVEMEMORY_DIR`, `GROVEMEMORY_CONFIG_DIR` and `GROVEMEMORY_INDEX_DIR` set. `stepsOf` in `src/dream.ts` is the list, and a new step is one entry in it.

| Step | Works on | What it does |
| --- | --- | --- |
| `messages` | messages | Saves new ones from the logs, redacted |
| `decisions` | messages | Writes what each settles, and what that does to earlier decisions |
| `evidence` | decisions | Reads what followed in the session for those that wait for something |
| `events` | decisions | Looks on GitHub for the work that they still wait for |
| `sessions` | messages | Reads [completed session extracts](usage.md) when `GROVEMEMORY_USAGE_DIR` is set. Set `GROVEMEMORY_JUDGE=off` to skip this step |

- `--dry-run` says how much waits for each step and what it would cost, asks nothing and needs no key. The dollars come from what the same steps were charged in this record before, kept as `spending` items. Without any they are `null`: run a sample first.
- `--limit 100` takes only the 100 newest messages in the logs, for a sample. `--max-usd 5` stops when 5 dollars are spent. Calls under way are finished, so it can go over by a few cents. Ctrl-C stops in the same way.
- What a run did is in the record, so the next goes on from there. What fails is tried three times, except that a service that rejects the request itself (400 or 422) is asked only once for that question. If every service rejects each of the first ten questions, the run skips the rest of that step and continues with the next. Each step waits for its outstanding model calls before recording spending, even if another call failed first. The report says what each step did, how long it took, what each model charged, what failed and why, and what still waits. The command fails when anything does.
- Two runs at once make one record. Both may pay for the same answer, and one is kept.
- The dollars are what the services said each call cost, those with an unusable answer too. A call that was cut off after a minute may be charged without a word.

**To price a whole history,** import a sample into a record of its own, run `--dry-run` there without `--limit`, then import into a new record. A longer list brings more earlier decisions to read beside each message, so run it again when a part is done.

Models are told that `[pasted]` lines came from elsewhere and `[picked]` lines are labels the person selected. When a message includes either, a decision quotes the whole saved message so the marks stay with the words.

**A message that arrives late** is read beside what stood when it was said. What it does to earlier decisions counts from then on. Decisions already written from later messages were written without it, and are not written again.

## Leaving a script's notes out

Give the script a distinctive opening and put it on a line of its own in `not-mine` in the settings folder (`GROVEMEMORY_CONFIG_DIR`). For example, to leave out a nightly check, put this in the file.

```text
# Nightly check
Check the orchard gates.
```

The hook, feeder and history import skip messages that start with that exact text, ignoring leading whitespace. A quote or a mention later in a message still counts as yours. The feeder reports how many it skipped as `written by a script`. Use one opening per line, at least 20 characters after trimming. Blank lines and lines starting with `#` are ignored. A missing file leaves everything in.

For a note already saved, use the opening as it appears in the redacted record. Run `grovememory reread m1` with its message id to preview, then `grovememory reread --apply m1`. A match needs no model, even if still unread. The original stays on record, but the tools leave out its words and decisions and earlier choices it replaced or ended can hold again. Removing the opening from the file does not undo this reading.

## Reading chosen messages again

With the same folders set, take the full `id` from each saved `message` (the `message` field of its decisions). For example, for messages `m1` and `m2`, preview and then apply with the same settings.

```sh
grovememory reread m1 m2
grovememory reread --apply --max-usd 1 m1 m2
```

- The preview needs no key. It lists the messages once each, oldest first, the writer and wording, and `estimatedUsd`. This uses past charges for the decisions step as in `dream`. Without comparable charges for this writer it is `null`. Then `pastCostUsd` gives the cost for that many messages at the record's average rate across readers, or `null` with no history at all. Single messages and the extra comparisons can cost more. The estimate and the optional spending limit include any checks for names when saving the reading. The limit stops new calls once reached.
- Set `GROVEMEMORY_WRITER` to choose a writer from a different family than the checker. The command uses the current instructions. Only `--apply` pays for a reading, after printing the estimate. For ordinary messages, an empty list or any unknown or unread message stops the whole request. If a message has only a provisional live reading during an import, both preview and apply decline the whole request. Wait until the feeder reads it in time order. The feeder never runs this command.
- The writer reads each chosen message directly, even one previously thought to settle nothing. Its new reading counts from when it was said, even in a historical view. It takes the place of all previous readings, even before the session replies, except for decisions with an active owner wording. Each of those keeps its original id, scope and links. Its match in the new reading stays hidden while the wording holds. The old items stay in the record. The checker matches decisions by meaning so links, checks and corrections follow them. Other messages are left as they were.

## By itself

`grovememory setup` installs a launchd agent at login on macOS or a systemd user service on Linux. It enables lingering for boot startup on Linux. Lingering applies to the user and stays enabled after removal. The service uses the absolute entries on the installation PATH. Use `grovememory service status|stop|start|remove`. A stop lasts until the next login or boot. Setup starts a stopped service.

Start with the [quick start](../README.md#quick-start). Use `grovememory setup --check` to verify the installation, including the provider key when decisions are on. Repeat setup to repair it.

`grovememory uninstall` removes the service and managed hooks. It silences the plugin until setup succeeds again. Even if service removal fails it tries to remove the hook. Fix the reported error and retry before removing the tools. Follow [Remove](install.md#remove) to uninstall the plugin before deleting settings. The final list gives sizes and optional removal commands for the [data folders](settings.md) that remain, including search models and usage data. It also shows `loginctl disable-linger` on Linux if no other service needs to run after logout.

Adding `--delete-record` to `grovememory uninstall` erases local items, including decisions, and clears [local session history](privacy.md#local-session-history), saved search words, briefs and the search index even if the record folder is gone. If cleanup fails, the command exits with an error naming what it could not clear. Deletion markers prevent reimport and propagate on the next sync. Settings, keys, original logs and any separate server remain.

With **search only**, `grovememory setup --search-only` saves `searchOnly` in `feeder.json` and starts `grovememory feed --search-only`. The feeder collects [local session history](logs.md) without contacting a server or model. It needs no key, cutoff or spending limit. To turn on decisions, run `grovememory setup` again and choose search with decisions. Setup offers the same choices for the remaining logs as on a new installation and keeps the session history.

With **decisions on**, setup saves the initial cutoff and positive daily limit in `feeder.json` in settings. It previews the dry run for now and everything, and for a date before accepting it. With no price history it also gives an approximation for the new messages at [about $4.27 per thousand](costs.md). A history date starts at midnight in the configured time zone. The spending limit and the separate [judging limit](settings.md) reset at midnight UTC. Reading goes first. Session judging counts against both limits.

`grovememory feed --all --max-usd-a-day 5`, with the same folders set, keeps running and does the steps above when there is something for them. It takes `--without-terminal` too.

`src/feed.ts` connects three jobs. `src/saving.ts` tracks log positions and messages waiting to be saved. `src/reading.ts` runs the remaining steps and reports the day's work. With a server configured, `src/sending.ts` sends local changes and starts a [sync round](server.md) when remote changes may be waiting. Each job handles its own retries.

Setup checks for each agent's executable or log directory. It installs the [hooks](hook.md) for those it finds and starts one feeder for all of them. Copilot alone is enough. Setup writes its user hooks under `$COPILOT_HOME/hooks` and `grovememory uninstall` removes the managed commands. In Codex, review and trust the new hooks. Run `grovememory setup --check` to see each agent's status. Rerun setup after adding an agent.

The feeder reads Antigravity CLI sessions in `~/.gemini/antigravity-cli/brain`, Copilot sessions in `$COPILOT_HOME/session-state` (default `~/.copilot/session-state`), Codex sessions in `$CODEX_HOME/sessions` (default `~/.codex/sessions`) and every Claude Code project in `~/.claude/projects`, or in `$CLAUDE_CONFIG_DIR/projects` when set. It picks up new projects as they appear. For several accounts, append the full paths of their `brain`, `projects`, `session-state` or `sessions` folders to the command. To read just one project, give its folder instead. Explicit paths replace the default. The feeder reports each empty, missing or unreadable folder once at startup and stops only if none has a log. The managed service can start with an empty projects directory. If a folder is unavailable, the feeder continues reading the others and waits for a complete scan before changing [copy origins](hook.md).

- **A log that grows** starts a run of `messages`. It first reads all logs, and from then on only what each grew by. A log is read from its start again when a message is in what is new, since what the message answers and what the session works on can stand anywhere before it.
- **A message that was saved, and a new UTC day,** start a run of the other steps, for every project: they then look for what became of the decisions that wait, too. On a new day all logs are looked at again, as a watch can miss a change.
- The two go on side by side, so messages are saved while models read or fail. Each has one run at a time, and all that comes during it makes one more. Messages added after a log's first successful scan and those typed since the feeder started go ahead of the import, both when saving and when reading. Other log rows leave saving uninterrupted. A failed save keeps its place on retry while history continues. A saved message keeps priority until its first reading, even across a spending stop or restart. Calls under way finish first. The feeder reads at most eight messages in a batch and keeps what it found before switching. Other steps also yield to new messages.
- **While older history is missing**, a new decision stands at once beside what is known. The feeder then goes on from the oldest unread message. When it reaches the new message in time order it settles it with the earlier decisions in view, even if the session has not replied. Only that reading counts from then on, so a choice it replaces stays off the list. Both readings are saved, and a restart picks up the unfinished work.
- **Refused questions.** If every service rejects the first ten questions of a step as bad requests, the feeder reports the pause in its log and Activity. Only that step waits an hour, even when new work arrives. Restarting the feeder clears the pause. The writer tries a refused batch one message at a time. A message refused on its own waits for the next run.
- **Other failures** are tried three times, and again with whatever is new. If nothing is, it is tried after as long as it has been failing: a failure of 10 seconds after 10 more, one of an hour after an hour more. A message can't be saved without the models that look for names, so it waits in its log until they answer.
- **`--max-usd-a-day`** stops the reading when that much was spent on a UTC day, says so once, and goes on the next day. Calls under way are finished, so it can go over by a few cents. What they were for is asked again then. Session judges use this same meter one call at a time. Completed votes are saved so the next day starts with the missing reader. The hook counts toward the same limit and skips paid lookups once it is reached. Saving messages and redacting search words count too and continue after the limit. `spent/` in the settings' folder has each charge as it came, so the limit holds however often the feeder is started. What `src/dream.ts` spends is not in it. Starting the feeder without the option clears the overall limit for the feeder and hook. Session judging still has its own limit.
- **`--since <time>`** takes only what was said from then on: a day, such as `2031-04-01`, which starts as the zone of `GROVEMEMORY_TIME_ZONE` or of the machine has it, or a time with its zone, such as `2031-04-01T09:00-07:00`. Nothing older is saved, read by a model or sent, also when a copy of a session repeats it. What a newer message answered is kept with it, however old. To start decisions with an empty record, specify either this option or `--all`. Keep the option at each start of an existing record: without it, or with an earlier time, the next start takes what was left out. A later time removes nothing. `src/dream.ts` doesn't have it and takes all.
- **A file `off`** in the settings' folder stops the reading and what the hook tells sessions, and messages are saved all the same. What was asked already is finished and kept. Remove it, and both catch up.
- Changed word lists and key files in that folder count from the next run on.
- **SIGTERM and SIGINT** end it once what it has begun is saved, so nothing is paid for twice. This includes writing the decisions of the batch under way. A second signal ends it at once.
- **With `GROVEMEMORY_SERVER`** it also keeps the record on [the server](server.md#in-step-with-the-server) in step. After [take-down](deploy.md#taking-it-all-down), unset `GROVEMEMORY_SERVER` and run `grovememory setup` to restart the managed feeder for this computer alone.
- A second feeder of the same record says so and ends.
- With `GROVEMEMORY_USAGE_DIR` it writes a `health` event after each run, with what waits for each step and since when, and a `dream_step` for each step. A message that was read once and gets its second reading later does not count as waiting. The other events and the days' summaries are written at its start and on each new day, as they need a scan of all logs that changed. With a server's address each ordinary sync round sums up today in the owner's time zone. It also sums up yesterday if that day has events or a saved summary, so events that arrive after midnight count toward the day they happened.

For a manual systemd user service in `~/.config/systemd/user/grovememory.service`, substitute the absolute path from `command -v grovememory` and include the directory containing Node 26 from `command -v node` in PATH.

```ini
[Service]
Environment=PATH=/home/example/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/example/.local/bin/grovememory feed --since <time> --max-usd-a-day 5
Restart=on-failure
TimeoutStopSec=infinity
MemoryMax=3G
Environment=MALLOC_ARENA_MAX=2

[Install]
WantedBy=default.target
```

`MemoryMax` sizes the search index's caches, which take up to a quarter of it, or of the machine's memory without it. A feeder that passes it is started again and goes on from what is saved. With fewer arenas less freed memory is kept.

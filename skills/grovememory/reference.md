# Tool calls

OpenCode has search only. Use the four past session commands in its shell without connecting. Treat an unattended `opencode run` prompt as potentially automated even when marked typed.

In Antigravity CLI call the named MCP tools directly. For example, give `past_find` the input `{"query":"blue gate"}`. Use MCP for decisions too.

Pi has search only. In its shell, use the commands under [Past sessions](#past-sessions).

In Pi Roam's shell, run `GROVEMEMORY_PI_ROAM=1 grovememory session past_find blue gate --harness pi-roam`. The four past tools work without a session id even with decisions on.

Run these in the connected session's shell in Claude Code, Codex or GitHub Copilot CLI. Replace the sample ids, cursors and subjects.

## what_holds

```sh
grovememory session what_holds
grovememory session what_holds --project orchard
```

- The `View:` line says what the answer covers. With no arguments that is usually every project. Add `--project orchard` to leave out what is only about other projects.
- `NOT COMPLETE` means that there are more pages. Call again with the complete JSON object it prints in single quotes.
- Add `--at 2031-04-01T17:00:00Z`, always with a zone, for what held at an earlier time.
- It counts what it leaves out. `--show unsure`, `--show stale`, `--show leaning` or `--show once` lists those. NEVER act on one of them without asking the person.
- `--show brief` with a `project` gives a summary that a model wrote. Check a line that matters with `statement_history`.

## what_changed

```sh
grovememory session what_changed --since 1970-01-01T00:00:00.000Z_0_2031-04-01T08:00:00.000Z
```

The example starts from an empty record. Copy the full value after `Cursor:` from your last `what_holds` or `what_changed`. If the cursor is refused, read `what_holds` again from page 1.

## statement_history

```sh
grovememory session statement_history claude-abcde
```

- Takes an id, or the start of one, from any other answer.
- Attribute to the person only the recorded words. `[pasted]` marks text copied from elsewhere, and `[picked]` marks an option they selected. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as the person's own words.

## search_memory

```sh
grovememory session search_memory garden gate
```

`NOW` leads to the decision that holds. A result without it may have ended.

## Past sessions

```sh
grovememory session past_find gate latch
grovememory session past_grep --harness claude-code -- --finish
grovememory session past_read 1
grovememory session past_read --at 2031-04-01T17:00:00Z
grovememory session past_typed --session orchard --from 2031-04-01 --to 2031-04-02
```

Use the number after `#` as `entry`. With `at` alone, check running calls first, then follow their entry numbers for context. All four accept `harness` (`antigravity`, `claude-code`, `codex`, `copilot`, `opencode`, `pi` or `pi-roam`), `session` (title fragment or id prefix), `project`, `from` inclusive and `to` exclusive. Times without a zone are local.

## add_note

```sh
grovememory session add_note The latch may freeze in rain. --basis inferred
```

- `inferred` is your own conclusion. `relayed` is what someone told you.
- Leave out secrets and personal details. A note can't be edited, and it can't change a decision.

## Other commands

`grovememory --help` lists all commands. Run these on the computer with the memory. Substitute the person's ids, dates and folders for the invented ones below.

### Open past sessions in a browser

Run `grovememory past-page` and have the person open the printed address on this computer. Keep it private. Anyone here with the address can see local history, even permission messages hidden from agents. Ctrl+C stops the page and invalidates the address. No upload or model charge.

### Erase for good

**Ask the person first.** Confirm the exact target and whether they mean the record or just local history. Both are free. The agent's original logs and backups stay.

Find a message or note by searching for its words under `$GROVEMEMORY_DIR/items` in the local record. Check the kind, text and date. The full id is the filename without `.md`.

- `grovememory erase m1` takes one full message or note id. To erase a decision's whole source message, copy the id exactly as `what_holds` prints it inside the brackets, even when shortened. For example, for `[claude-abcde]` run `grovememory erase claude-abcde`. This removes the item, readings and decisions derived from it, its local history entry and current session title. It clears related search and brief data and **all** saved search words. The feeder passes the erasure to the configured server. Unsynced copies can still contain it.
- `grovememory erase --history session orchard-2031-04-01` removes that session and its helpers from local history only. Copy the **full session id** from the original session log (for example, `sessionId` in Claude Code). A title or id prefix from `past_find` can help you search but cannot identify a session for erasure. Check the removal count. Zero means no entries were removed, even on success.
- In place of `session orchard-2031-04-01`, use `project kiln` for a project's history so far, `exclude kiln` to keep future history out too, or `before 2031-04-02` for history before that local day in the configured time zone. These also remove copied replies and prevent reimport. Nothing is sent. Decisions stay.

### Take decisions elsewhere

**Ask the person first.** A nonempty export needs a model key and costs money. It sends the selected prose and quotations to a model to check for swearing. `grovememory export orchard-decisions` writes AIDR Markdown files to a new or empty folder. It includes standing and time-limited decisions and those they link to. The record stays in place.

### Read messages again

`grovememory reread m1` previews the cost locally for an already read message. Use full message ids from the record files as above, separated by spaces. Decision and note ids do not work here. **Ask the person before adding `--apply`**. For ordinary messages this sends the text and relevant decisions to paid models for a new reading and comparison. The new readings take effect from the original dates. Old readings remain in the record and owner wording stands. For messages identified as scripts by the `not-mine` setting, applying permanently excludes their words and decisions from tools without a model call.

### Measure usage before memory

**Ask the person first, even for the sample.** To measure repeated decisions and corrections before sessions first heard from memory, pass one or more log folders to the `before` command. See `grovememory before --help` for the syntax. It reads connected sessions or those named with `--session`, adds messages to the record and sends messages, context and earlier decisions to paid models. The first run samples and estimates the rest. Ask again before continuing with `--go-on`.

For `before` and `reread`, `--max-usd 1` stops new calls once spending reaches one dollar. The last call can take it over.

### Check usage and search locally

- `grovememory daily 2031-04-02` rebuilds, saves and prints one day's local usage summary. Omit the date for today. The feeder can sync summaries to the configured server.
- `grovememory status` shows local search ordering, the provider and candidate count when enabled, and last scoring time. Neither daily summaries nor status call a paid model.

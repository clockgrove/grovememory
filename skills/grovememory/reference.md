# Tool calls

Run these in the connected session's shell in Claude Code, Codex or GitHub Copilot CLI. Replace the sample ids, cursors and subjects.

## what_holds

```sh
grovememory session what_holds
grovememory session what_holds '{"project":"orchard"}'
```

- The `View:` line says what the answer covers. With no arguments that is usually every project. Add `"project":"<repository name>"` to leave out what is only about other projects.
- `NOT COMPLETE` means that there are more pages. Call again with the exact arguments it prints.
- Add `"at":"2031-04-01T17:00:00Z"`, always with a zone, for what held at an earlier time.
- It counts what it leaves out. `"show":"unsure"`, `"stale"`, `"leaning"` or `"once"` lists those. NEVER act on one of them without asking the person.
- `"show":"brief"` with a `project` gives a summary that a model wrote. Check a line that matters with `statement_history`.

## what_changed

```sh
grovememory session what_changed '{"since":"cursor"}'
```

Use the cursor of your last `what_holds` or `what_changed`. If the cursor is refused, read `what_holds` again from page 1.

## statement_history

```sh
grovememory session statement_history '{"id":"decision-id"}'
```

- Takes an id, or the start of one, from any other answer.
- Attribute to the person only the recorded words. `[pasted]` marks text copied from elsewhere, and `[picked]` marks an option they selected.

## search_memory

```sh
grovememory session search_memory '{"query":"garden gate"}'
```

`NOW` leads to the decision that holds. A result without it may have ended.

## Past sessions

```sh
grovememory session past_find '{"query":"gate latch"}'
grovememory session past_grep '{"pattern":"--finish","harness":"codex"}'
grovememory session past_read '{"entry":42}'
grovememory session past_read '{"at":"2031-04-01T17:00:00Z"}'
grovememory session past_typed '{"session":"orchard","from":"2031-04-01","to":"2031-04-02"}'
```

Use the number after `#` as `entry`. With `at` alone, check running calls first, then follow their entry numbers for context. All four accept `harness` (`claude-code`, `codex` or `copilot`), `session` (title fragment or id prefix), `project`, `from` inclusive and `to` exclusive. Times without a zone are local.

## add_note

```sh
grovememory session add_note '{"text":"The latch may freeze in rain.","basis":"inferred"}'
```

- `inferred` is your own conclusion. `relayed` is what someone told you.
- Leave out secrets and personal details. A note can't be edited, and it can't change a decision.

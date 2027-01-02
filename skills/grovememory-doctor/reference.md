# Trace one symptom

OpenCode has search only. Run `grovememory setup --check` to check its database and local instructions. OpenCode supplies no session id and needs no connection hook.

If `grovememory setup --check` prints `Search only.`, decisions are off: nothing is captured, judged, told or charged, and there are no events. Only [Past session not found](#past-session-not-found) applies. For the other symptoms say so, and offer `grovememory setup` with decisions.

## Where to look

Events are in `$GROVEMEMORY_USAGE_DIR/events/YYYY-MM-DD/<source>.ndjson`, by default under `~/.grovememory/usage`. Days are UTC. Read only the day in question, and filter by source, time and kind. For a `failure`, see where and why, then look for a later success of the same work. No events at all can mean that tracking is off.

## Forgot

1. `message_in` from the feeder: the message was captured. If it is missing, check `grovememory service status` and that the agent writes logs.
2. `judged`: a model has read it. If it is missing, `health` shows what still waits. Let it finish.
3. `decision_ended`: it no longer holds, and the memory was right to leave it out.
4. `told`: the hook passed it to a session. `served` and `searched` show what a tool call returned.

A search or the hook's short list can miss a decision that is there. The repair is to read all pages of `grovememory session what_holds`. Leave the project out: the decision can be filed under another one.

## Wrong

Run `grovememory session statement_history decision-id` for that one id. Tell apart a replaced decision, a decision of another project and a session's note. The person corrects it by saying what holds now, or in the web app.

## Silent

1. Check the default and manual switches with `grovememory connect`. If the session needs a manual connection, offer `grovememory connect on`.
2. `grovememory service status`. If it is stopped, offer `grovememory service start`.
3. The agent must have started after `grovememory setup`. If it was open then, have the person quit and resume it. In Codex, the hooks must also be trusted.
4. The session's shell must have its id: `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, `COPILOT_AGENT_SESSION_ID` or `ANTIGRAVITY_CONVERSATION_ID`.

Pi has search only. Check `PI_SESSION_ID` in its shell and run `grovememory setup --check` for the extension. For missing sessions, check `PI_CODING_AGENT_SESSION_DIR`, the `sessionDir` setting and the default `sessions` folder under `PI_CODING_AGENT_DIR` (default `~/.pi/agent`). Older unattended prompts look typed because Pi records no difference without the extension.

For Antigravity CLI, check `SessionStart` and `PreInvocation` in `~/.gemini/config/hooks.json`. A connected main conversation gets news before model calls when decisions are on. Check `grovememory` in `~/.gemini/config/mcp_config.json` and try the MCP tool `past_find` with words from a known session. Rerun setup for a missing server or to approve CLI search rules. Without a conversation ID, MCP denies calls with decisions on. In search-only mode only the global switch stops unidentified calls. For missing typed messages, check that the corresponding conversation and text appear in `~/.gemini/antigravity-cli/history.jsonl`. Antigravity CLI doesn't mark pasted text, so GroveMemory can read a paste as the person's own words.

For agents with decisions, the first look only sets a starting point. To test, have the person type a message in another session, then look for `told` after this session's next prompt.

## Past session not found

For Pi Roam, check that the session is stored locally. Look for reports of missing, busy or unsupported databases. Retry busy stores later. Search with `--harness pi-roam` and use `past_grep` for messages from anyone besides the Pi owner.

1. Run `grovememory service status`. If the service is stopped, entries since then are missing. While it fills the store for the first time, each answer says how far it is, the newest sessions first.
2. Try `past_grep` with a word that must be in it. `past_find` ranks and shows only the best matches.
3. Ask the person whether the session, its project or everything before a day was removed or left out. Removed history isn't read in again.
4. A message that gives a permission to another session, or was typed there a moment ago, is left out for this one.

## Too expensive

1. Add up `dream_step` by UTC day and `step`: `sessions` and `corrections` are judging, the others are reading. Add up `hook_charge` for prompt lookups. Cloudflare's bill is not in the events.
2. A sudden rise in reading usually means old history is being read. Check the start date and daily limit in `feeder.json` in the settings folder.
3. Agree a lower `limit` or a later `since` with the person, change it in `feeder.json`, and have them run `grovememory setup` to apply it. Setup does not ask for either again.

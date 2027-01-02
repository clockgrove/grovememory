# Telling a running session

With **search only**, sessions connect automatically, even for unattended runs. The hook tells a connected session how to run [`past_find`](tools.md). Claude Code and Codex receive the instructions on `SessionStart`. If GroveMemory is paused globally or for that session at startup, the next `UserPromptSubmit` after it resumes delivers them once. Copilot CLI receives them once on the next prompt or tool result after `sessionStart` or `preCompact`. The hook sends no decisions or news. Setup skips the Codex sandbox question.

With **decisions on**, setup asks whether to connect new sessions automatically (default yes). It saves the answer as `autoConnect` in `feeder.json`. If false or absent, sessions need a manual connection. If true, the hook waits until the log shows an interactive session. When that is unknown at startup, it withholds decisions and checks again on later calls. Unattended runs (`agy -p`, `claude -p`, `codex exec`, `copilot -p`) can still connect with `grovememory connect on`.

In [T3 Code](logs.md#t3-code), automatic connection with decisions on waits for a prompt from you in that agent's own session. It then receives the same decisions and news as a terminal session. A session with only automated messages stays disconnected, even if you typed elsewhere in the thread.

**Antigravity CLI** shares `~/.gemini/config/hooks.json` with the Antigravity app and IDE. Setup adds `SessionStart` and `PreInvocation` commands there. Uninstall removes only GroveMemory's commands. The hook sends instructions to the CLI through `injectSteps` with a `systemMessage`. With automatic connections on, search instructions can arrive before the first prompt. The short note names the [MCP tools](tools.md#connected-sessions). With decisions on, MCP requires an identified interactive or manually connected session. In search-only mode, subagents also get search instructions. The hook uses `rootConversationId` and the MCP server uses the [root ID on each call](tools.md#connected-sessions) for shared connection and pause settings. The hook falls back to the current conversation ID. With only the root ID, MCP cannot show private permissions to any session.

Outside T3 Code, automatic connection with decisions on waits for the conversation to appear in terminal history. The hook checks again before model calls. A connected session gets what holds at startup or on its first connected call, and again after compaction. It gets news before each model call. When terminal history arrives late, the hook rechecks the affected conversation for news. It keeps separate positions for terminal history and transcript rows so an unmatched request does not make every call reread the log. A fork continues from what its original heard. A subagent receives nothing and leaves the main conversation's news unread.

With decisions on, `src/hook.ts` tells a connected session four things:

- **On its first look, at startup and after compaction,** how to call the [memory tools](tools.md) through MCP in Antigravity CLI or the shell in other agents.
- **At its start and after a compaction, what holds** for the projects it works on and everywhere: a short list, the newest first.
- **When a prompt arrives and the current list overflows,** older decisions that bear on what the person just asked. The hook looks at what still holds for the session's current projects and everywhere. It gives a decision once per context unless what it says changes.
- **With each prompt and after each round of tool calls, what is new:** what the person sent to their other sessions since it last looked, plus messages that had to wait for room. When any of those appear, the hook tells the session to compare send times because it may already have seen a newer instruction. Each line of the title, message and reply starts with `>`. A line also ends at a vertical tab, a form feed, U+0085, U+2028 and U+2029, since a terminal or a model may take each for a line end. The title fits one line of up to 120 characters. [Pastes and picks](logs.md) keep their marks. Each message has the session it was said to, where that one works, the time, and the end of what it answered. The hook and the judge keep the last 500 UTF-16 code units, leaving out a character that crosses the cut. The hook marks a shortened reply with `...`.

**In GitHub Copilot CLI**, setup manages `$COPILOT_HOME/hooks/grovememory.json` (default `~/.copilot/hooks/grovememory.json`). With decisions on, the `sessionStart` hook marks the place in the logs. Copilot accepts added text on `userPromptSubmitted` and `postToolUse`, so the first prompt carries what holds, shell instructions and any news since startup. After `preCompact`, the next prompt or tool result repeats what holds and the shell instructions along with any news. A tool result can also carry this context if `sessionStart` finishes after the first prompt. Later prompts and tool results carry news in `additionalContext`. Uninstall removes the commands marked `GROVEMEMORY_COPILOT_MANAGED=1`. The optional plugin supplies the three skills.

**In Codex**, setup adds command hooks to `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`). Review and trust them in Codex. The plugin supplies the skills. The managed hook returns `hookSpecificOutput.additionalContext` for `SessionStart`, `UserPromptSubmit` and `PostToolUse` when there is something to tell a connected session. Setup sets `additionalContextLimit` to `0` on these handlers so Codex passes the full delivery to the model. GroveMemory still limits how much it sends. Claude Code uses `PostToolBatch` for the last of these. In `hooks.json`, uninstall removes only entries marked `GROVEMEMORY_CODEX_MANAGED=1`.

**In the Codex sandbox**, a connected session can run `grovememory session what_holds` and `grovememory session statement_history green` against a read-only local record. Substitute a decision id from the first answer. Both commands run in one process with no input from stdin. Search updates the index, adding a note writes to the record, and `grovememory connect on` and `off` write to settings. Calls to a server need network access. When blocked, request approval to run the same command outside the sandbox.

To allow session tools without repeated approval, choose search with decisions in `grovememory setup` and answer yes to the Codex sandbox question (default no). Setup shows this rule before saving it in `$CODEX_HOME/rules/grovememory.rules`:

```text
prefix_rule(pattern = ["grovememory", "session"], decision = "allow")
```

The rule applies to every command starting with `grovememory session`, including reads. It does not cover `connect`, `setup` or `uninstall`. With moved settings, a leading assignment such as `GROVEMEMORY_CONFIG_DIR=/path/to/settings grovememory session what_holds` prevents a match. Request approval separately for that command. Run `grovememory setup --check` to check the rule and hook trust. Trust the hooks separately in Codex. Uninstall removes the rule file.

**With the Claude Code plugin**, put the installed `grovememory` on PATH. The plugin checks for setup (`feeder.json`) and gives one line of guidance at session start if setup or the executable is missing. It passes each event to `grovememory hook`, which gives connected sessions their [tool commands](tools.md). No MCP registration is needed.

For each event the plugin steps aside for an existing GroveMemory command in Claude's user, project or project-local settings. The managed hook also steps aside for a manual command like the one below. This keeps the manual command's log folders and switches. Each new start and compaction still gets its own context.

`grovememory setup` manages these three handlers in `settings.json` under `CLAUDE_CONFIG_DIR` (default `~/.claude`). It leaves other handlers alone. `grovememory uninstall` removes the handlers marked `GROVEMEMORY_MANAGED=1`. The `uninstalled` file in settings silences the plugin, including its setup hint, until setup succeeds again. Uninstall the plugin before deleting settings.

**To install it manually,** put this under `hooks` in Claude Code's settings, once each for `SessionStart`, `UserPromptSubmit` and `PostToolBatch`. That one entry serves every session, and does nothing until one is connected:

```json
[
  {
    "hooks": [
      {
        "type": "command",
        "command": "grovememory hook",
        "timeout": 15
      }
    ]
  }
]
```

When running the source directly without `GROVEMEMORY_DIR` it tells only what is new. Set `GROVEMEMORY_BRIEF_DIR` too for the lines of [briefs](briefs.md) that are kept there, and `GROVEMEMORY_USAGE_DIR` to count what it did.

The hook reads Antigravity CLI logs in `~/.gemini/antigravity-cli/brain`, Copilot logs in `$COPILOT_HOME/session-state`, Codex logs in `$CODEX_HOME/sessions` (default `~/.codex/sessions`) and all Claude Code projects in `~/.claude/projects` or, when set, `$CLAUDE_CONFIG_DIR/projects`. To use other folders, append the same full paths as for [the feeder](reading.md#by-itself). One project's folder also works. Add `--without-terminal` if the feeder uses it.

The hook shares the [Codex log reader](logs.md#codex) with the feeder. Tests cover Codex 0.177.3 `item_completed` events (`UserMessage` and `AgentMessage`) and the 0.145.0 format (`user_message`, `agent_message` and assistant `response_item` rows). Run `grovememory setup --check` to check recent logs for an unfamiliar format.

**To turn it on and off,** for non-default settings prefix each command below with `GROVEMEMORY_CONFIG_DIR='<settings folder>'` using the same full path as the hook.

| Command | What it does |
| --- | --- |
| `grovememory connect on [<id>...]` | Connects sessions, or without an id the one it is run in. `/status` shows a session's id |
| `grovememory connect off [<id>...]` | Disconnects them |
| `grovememory connect` | Shows the default and lists sessions switched on or off by hand |
| `touch <settings' folder>/off` | Quiets it for all. Remove the file, and each is told what came in the meantime |

Run `grovememory connect on` inside the session for immediate instructions. While globally off, the hook stays quiet and gives the instructions on its first look after the memory is back on. The installed [tool commands](tools.md) need `grovememory` on the session shell's PATH. They include `GROVEMEMORY_CONFIG_DIR` when settings have moved. Direct checkout commands include both the settings folder and the full script path. Neither requires GroveMemory variables when starting any agent. Copilot supplies `COPILOT_AGENT_SESSION_ID`, Codex supplies `CODEX_THREAD_ID` and Claude Code supplies `CLAUDE_CODE_SESSION_ID`. Nothing is installed in the working folder. Each call checks the connection again, so `off` stops even a command the session remembers.

**The [page](page.md#settings) switches one connected session separately.** Once the computer takes over an off switch, that session hears nothing at its next prompt or tool call. Other hooks and the feeder skip messages sent by that session while switched off. Turning it on resumes delivery. What it heard and what the record already holds stays. The settings file `switches` keeps the times the computer changed each switch so reading logs again skips the same messages. A connected copy has its own switch.

While the computer is offline it follows the last settings it received. A tool call through `src/session.ts` to the server also follows the switch there, even before the feeder catches up. This is separate from the global pause, which still lets messages be saved.

- A copy of a session, which a fork or a move makes, counts as its original does until `on` or `off` is said for the copy itself. The start of its log says of which it is a copy. Only copies have an entry in `origins/`. The feeder removes entries for missing logs only after it can scan every log folder. It first links surviving copies to the nearest ancestor that still has a log or an explicit setting. `/clear` begins a new session that follows the default.
- An explicit switch takes precedence over the default. A disconnected session exits silently before looking for news.
- What is new comes from the logs and not the record, so nothing waits for `dream`. Reading this news needs no model. Formats and the owner's `remove.txt` are taken out on this machine, from every field that the hook prints, project names too. Names are not, because finding them takes a model.
- What holds comes from the record, so it has only what `dream` has read. The projects are that of the session's folder and those it worked on last. It is [ready before it is asked for](record.md): a start took about 0.5 s with 500 invented items and with 50,000 alike, on a busy machine. Only when it has to be made first is the whole record read, which took 20 s and 1.2 GB for 50,000. A session waits 5 s for that and then starts without, and the next one has it.
- Timed decisions in the list show when they end in `GROVEMEMORY_TIME_ZONE` or the computer's zone. Other waits name their event.
- When the current list fits, prompts cost nothing extra. Otherwise, on `UserPromptSubmit` the hook marks pasted lines in the prompt, takes out known formats and `remove.txt` words locally, then sends the remaining prompt (which may include names) and unseen decisions to `google/gemini-decision-2` through the [same providers](redaction.md). It asks only if there are candidates and the [feeder's UTC spending limit](reading.md) has not been reached. At the limit the session still gets its usual news. Without a configured model key, on failure or after five seconds, the session still gets its usual news. Tool calls never ask.
- A session's first look only marks how far each log goes, and gives it what holds. If a folder is unreadable, the hook keeps the positions of unseen logs. From then on a message is told once. A hook holds a SQLite lock for its session through delivery and saving. A concurrent tool batch leaves delivery to the lock holder. A prompt or start waits up to five seconds and reads the updated position. If still busy, it gives its own context without sending news or changing the position. With decisions on, `looks/` in the settings' folder keeps log positions, waiting and delivered message ids and fingerprints of delivered decisions. With search only, an empty `looks/<session>.search-help` file marks a session waiting for instructions. The hook removes it when it delivers them. Neither mode stores text in `looks/`.
- A copied session goes on from what its original was told, and is not told what was said to that one before the copy. To the others, what a copy repeats of its original is no news.
- Copilot keeps its news position through compaction. In Claude Code and Codex, after a compaction the hook tells again what came during the context that is gone, since the summary may have kept the older decision.
- Claude Code keeps 10,000 characters of what a hook adds, and what holds takes at most 4,500 of them. It tries the newest messages first and shows those that fit in time order. It says how many still wait and reads those again from the logs on the next look. If none fits, it shortens the newest one. If there is only room for its header, it waits too. Where it has read the record, a message that settled nothing that counts now gives way first.
- Each entry has an id, and it asks the session to name the id of one that changes what it does. That is what `used` counts.
- Between starts, after the first look, it adds nothing when there is neither news nor a decision to give. When something fails it says nothing, and writes a `failure` event.
- A subagent is told nothing: it would take what its session has yet to hear.
- It says that each message was for the session named and is for knowing, not for doing. A strong model kept to that, and a small one did not always.

**What it is worth,** in a replay of 20 real changes. Each session had the old decision in its context when the person changed it elsewhere, and then got a request where it mattered. A strong model acted on the old decision in 18 of 20 with nothing added, in 4 with the answer of `what_changed`, and in none with the messages as they were said. With the wording that messages have now, it did in 1 of 20. The ids, and the list at the start, came later and were not in the replay.

## Permissions

At startup and after compaction a session gets its standing permissions, including those from the shared part of a resumed or copied log. An order for one occasion stays off the list. Once a message has been read as permissions alone, the hook leaves it out of other sessions' news. Unread news gives no authority.

Holds and prohibitions remain shared. A grant explicitly opened to everyone includes the person's words and what they cover. It covers nothing else. For money, deleting, publishing or releasing, keys or access, other sessions must ask first even when a grant names everyone. Memory cannot answer any agent's permission prompt.

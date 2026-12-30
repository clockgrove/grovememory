# Connected tools

In Claude Code, Codex or GitHub Copilot CLI, run these commands in the connected session’s shell. Use the command prefix the hook printed. With default settings these are examples. Replace sample values with the requested subject, id or cursor.

- `grovememory session what_holds` gives current decisions for this view. Follow each next-page argument. Use `'{"project":"*"}'` only when a wider view is needed. For a past time use `at`. A brief is a summary. Verify important lines.
- `grovememory session what_changed '{"since":"cursor"}'` refreshes the same view. On a refused cursor reread the full list. Very recent messages can still be waiting.
- `grovememory session statement_history '{"id":"decision-id"}'` traces replacements and wording. A decision sentence may be model-written. Attribute only the recorded words to the person, distinguishing pasted text and picked labels. Respect an ASK FIRST hold until clarified.
- `grovememory session search_memory '{"query":"garden gate"}'` finds messages, decisions and notes. Check NOW and the current list before relying on a hit. A NOTE belongs to a session and settles nothing.
- `grovememory session add_note '{"text":"The latch may freeze in rain.","basis":"inferred"}'` saves your conclusion. Use `relayed` for something someone reported to you. Leave out secrets and personal details. Notes are searchable, cannot revise a decision, and cannot be edited with these tools.

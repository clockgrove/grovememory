import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { historyFile, scanHistory } from "../src/history-store.ts";
import { messagesIn } from "../src/logs.ts";

test("Antigravity timestamps are outside tool output and picked answers", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "agy-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const brain = join(settings, "brain");
  const record = join(settings, "record");
  const folder = join(brain, "bed", ".system_generated", "logs");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(settings, "history.jsonl"),
    JSON.stringify({ conversationId: "bed", display: "/plan", type: "slash" }) + "\n",
  );
  const created = "Created At: 2031-04-01T01:02:03.123456Z";
  const completed = "Completed At: 2031-04-01T01:02:05Z";
  const output = `log\n${created}\n${completed}\nend`;
  const ask = { name: "ask_question", args: { questions: [{ question: "Which bulbs?" }] } };
  const rows = [
    { type: "PLANNER_RESPONSE", tool_calls: [{ name: "inspect" }, ask, ask, { name: "inspect" }] },
    { type: "GENERIC", content: `${created}\n${output}\n${completed}\n` },
    { type: "ASK_QUESTION", content: `${created}\r\n${completed}\r\nA1: Tulips` },
    { type: "GENERIC", content: `${created}\n${completed}` },
    { type: "GENERIC", content: "Created At: dawn\nCompleted At: sunset" },
    {
      type: "PLANNER_RESPONSE",
      tool_calls: [
        { name: "call_mcp_tool", args: { ServerName: "grovememory", ToolName: "past_find" } },
        { name: "mcp_grovememory_past_read" },
        { name: "call_mcp_tool", args: { ServerName: "garden", ToolName: "past_find" } },
      ],
    },
    { type: "GENERIC", content: "copied search" },
    { type: "GENERIC", content: "copied context" },
    { type: "GENERIC", content: "garden result" },
  ];
  await writeFile(
    join(folder, "transcript_full.jsonl"),
    rows
      .map(
        (row, step_index) =>
          JSON.stringify({
            ...row,
            step_index,
            source: "MODEL",
            created_at: new Date(Date.UTC(2031, 3, 1, 1, 2, step_index)).toISOString(),
          }) + "\n",
      )
      .join(""),
  );
  await scanHistory({ settings, roots: [brain], record, readers: 1 });
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  assert.deepEqual(
    db
      .prepare("SELECT result FROM entries WHERE result LIKE 'copied%' OR result = 'garden result'")
      .all()
      .map((r) => r.result),
    ["garden result"],
  );
  assert.deepEqual(
    db
      .prepare("SELECT result FROM entries WHERE name='inspect' ORDER BY rowid")
      .all()
      .map((r) => r.result),
    [output, "Created At: dawn\nCompleted At: sunset"],
  );
  assert.deepEqual(
    db
      .prepare("SELECT body FROM entries WHERE kind='typed'")
      .all()
      .map((r) => r.body),
    ["A1: Tulips"],
  );
  assert.deepEqual(
    (await messagesIn([brain])).map((m) => [m.text, m.answering]),
    [["[picked] A1: Tulips", "Which bulbs?"]],
  );
});

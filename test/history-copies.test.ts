import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { forgetHistory, historyFile, scanHistory } from "../src/history-store.ts";

test("session erasure clears copied answers in Claude Code, Codex and Copilot even on replay", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "history-copies-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const record = join(settings, "record");
  const roots = ["projects", "sessions", "session-state"].map((name) => join(settings, name));
  const file = historyFile(record);
  const logs = [
    "projects/tree/leaf.jsonl",
    "sessions/2031/04/01/rollout-bud.jsonl",
    "session-state/twig/events.jsonl",
  ].map((path) => join(settings, path));
  const at = (n: number) => new Date(Date.UTC(2031, 3, 1, 0, 0, n)).toISOString();
  const row = (n: number, type: string, fields: object) =>
    JSON.stringify({ type, timestamp: at(n), ...fields }) + "\n";
  const claude = (n: number, type: string, fields: object) =>
    row(n, type, { sessionId: "leaf", uuid: "a" + n, ...fields });
  const cx = (n: number, type: string, payload: object) => row(n, type, { payload });
  const cp = (n: number, type: string, data: object) => row(n, type, { id: "c" + n, data });
  const bodies = [
    claude(1, "assistant", {
      forkedFrom: { sessionId: "tree" },
      message: { content: [{ type: "text", text: "Copied oak" }] },
    }) + claude(4, "user", { origin: { kind: "human" }, message: { content: "Yes" } }),
    cx(2, "session_meta", { id: "bud", source: "cli", forked_from_id: "tree", timestamp: at(2) }) +
      cx(2, "event_msg", { type: "task_started", started_at: Date.parse(at(0)) / 1000 }) +
      cx(2, "event_msg", { type: "agent_message", message: "Copied elm" }) +
      cx(3, "event_msg", { type: "task_started", started_at: Date.parse(at(3)) / 1000 }) +
      cx(4, "event_msg", { type: "user_message", message: "Yes" }) +
      cx(5, "event_msg", { type: "agent_message", message: "Local ash" }) +
      cx(6, "event_msg", { type: "user_message", message: "Again" }),
    cp(2, "session.start", { sessionId: "twig" }) +
      cp(1, "assistant.message", { content: "Copied fir" }) +
      cp(3, "session.info", {
        infoType: "fork",
        message: 'Forked from "Tree" (tree) as "Twig" (twig).',
      }) +
      cp(4, "user.message", { clientTurnId: "t", content: "Yes" }),
  ];
  for (const [i, path] of logs.entries()) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bodies[i]!);
  }
  const scan = () => scanHistory({ record, settings, roots, readers: 1 });
  function answers(path = file) {
    using db = new DatabaseSync(path, { readOnly: true });
    return db
      .prepare("SELECT session,answering FROM entries WHERE kind='typed' ORDER BY harness,at")
      .all()
      .map((r) => [r.session, r.answering]);
  }
  await scan();
  assert.deepEqual(answers(), [
    ["leaf", "Copied oak"],
    ["bud", "Copied elm"],
    ["bud", "Local ash"],
    ["twig", "Copied fir"],
  ]);
  forgetHistory(record, "session", "tree");
  const remaining = [
    ["leaf", null],
    ["bud", null],
    ["bud", "Local ash"],
    ["twig", null],
  ];
  assert.deepEqual(answers(), remaining);
  for (const path of logs) await appendFile(path, "\n");
  await scan();
  assert.deepEqual(answers(), remaining);
  assert.equal((await readFile(file)).includes("Copied"), false);

  const fresh = join(settings, "fresh");
  forgetHistory(fresh, "session", "tree");
  await scanHistory({ record: fresh, settings, roots, readers: 1 });
  assert.deepEqual(answers(historyFile(fresh)), remaining);
});

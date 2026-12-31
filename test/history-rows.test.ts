import assert from "node:assert/strict";
import { mkdir, writeFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { HistoryFill, historyFile } from "../src/history-store.ts";
import { home } from "./helpers/setup.ts";

test("bad rows and an unreadable archive leave later and older history readable", async (t) => {
  const { env, logs, settings, root } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  const timestamp = "2030-01-01T00:00:00Z";
  const line = (row: object) => JSON.stringify({ timestamp, ...row }) + "\n";
  const say = (uuid: string, text: string) =>
    line({
      uuid,
      type: "assistant",
      sessionId: "kiln",
      message: { content: [{ type: "text", text }] },
    });
  const old = join(logs, "old.jsonl");
  await writeFile(old, say("a", "older"));
  await utimes(old, 1, 1);
  await writeFile(
    join(logs, "new.jsonl"),
    say("b", "before") +
      line({
        type: "assistant",
        sessionId: "kiln",
        uuid: "bad",
        message: {
          content: [
            null,
            { type: "tool_use", id: "x", name: 123 },
            { type: "text", text: "inside" },
          ],
        },
      }) +
      line({ type: "user", sessionId: 123, uuid: "bad2", message: { content: "ignored" } }) +
      say("c", "after"),
  );
  const folder = join(root, "sessions/2030/01/01");
  await mkdir(folder, { recursive: true });
  const archive = join(folder, "rollout-bad.jsonl.zst");
  await writeFile(archive, "not a frame");
  const scan = { record, settings, roots: [logs, join(root, "sessions")], readers: 1 };
  const fill = new HistoryFill(scan);
  t.after(() => fill.close());
  await fill.pass();
  function bodies() {
    using db = new DatabaseSync(historyFile(record), { readOnly: true });
    assert.equal(db.prepare("SELECT count(*) AS n FROM logs WHERE stamp IS NOT NULL").get()?.n, 3);
    return db
      .prepare("SELECT body FROM entries ORDER BY body")
      .all()
      .map((r) => r.body);
  }
  assert.deepEqual(bodies(), ["after", "before", "inside", "older"]);
  assert.equal(await fill.pass(), 0);
  await writeFile(
    archive,
    zstdCompressSync(
      line({ type: "session_meta", payload: { id: 3 } }) +
        line({ type: "session_meta", payload: { id: "wheel", source: "cli", timestamp } }) +
        line({ type: "event_msg", payload: { type: "user_message", message: "restored" } }),
    ),
  );
  assert.equal(await fill.pass(), 1);
  assert.deepEqual(bodies(), ["after", "before", "inside", "older", "restored"]);
});

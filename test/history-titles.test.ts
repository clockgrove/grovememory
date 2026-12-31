import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { forgetHistory, forgetIds, historyFile, scanHistory } from "../src/history-store.ts";
import { entryHeader } from "../src/past.ts";
import { home } from "./helpers/setup.ts";

test("old and erased titles disappear from disk and stay gone until renamed", async (t) => {
  const { env, logs, settings, root } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  const file = historyFile(record);
  const sessions = join(root, "sessions");
  const folder = join(sessions, "2031/01/03");
  await mkdir(settings, { recursive: true });
  await mkdir(folder, { recursive: true });
  const scan = () => scanHistory({ record, settings, roots: [logs, sessions], readers: 1 });
  const at = (day: number) => new Date(Date.UTC(2031, 0, day)).toISOString();
  const line = (row: object) => JSON.stringify(row) + "\n";
  const id = "wheel-abcdefghi";
  const rename = (day: number, customTitle: string) =>
    line({ sessionId: id, type: "custom-title", timestamp: at(day), customTitle });
  const say = (day: number, content: string) =>
    line({
      sessionId: id,
      type: "user",
      origin: { kind: "human" },
      uuid: "u" + day,
      timestamp: at(day),
      message: { content },
    });
  const log = join(logs, "wheel.jsonl");
  const index = join(root, "session_index.jsonl");
  const old = line({ id: "kiln", thread_name: "Earlier glaze", updated_at: at(1) });
  await writeFile(index, old);
  await writeFile(
    join(folder, "rollout-kiln.jsonl"),
    line({
      timestamp: at(3),
      type: "session_meta",
      payload: { id: "kiln", timestamp: at(3), source: "cli" },
    }) +
      line({
        timestamp: at(3),
        type: "event_msg",
        payload: { type: "user_message", message: "Continue" },
      }),
  );
  const first = rename(1, "Earlier paint") + say(3, "Continue");
  await writeFile(log, first);
  function titles() {
    using db = new DatabaseSync(file, { readOnly: true });
    return db
      .prepare("SELECT * FROM entries ORDER BY session,at")
      .all()
      .map((row) => {
        if (!row.title)
          assert.ok(
            entryHeader(row, String).includes(" " + String(row.session).slice(0, 12) + " ·"),
          );
        return row.title;
      });
  }
  await scan();
  assert.deepEqual(titles(), ["Earlier glaze", "Earlier paint"]);
  forgetHistory(record, "before", at(2));
  assert.deepEqual(titles(), [null, null]);
  assert.equal((await readFile(file)).includes("Earlier"), false);
  const second = say(4, "Jasmine pattern") + rename(5, "Jasmine pattern");
  await appendFile(log, second);
  await appendFile(index, "\n");
  await scan();
  assert.deepEqual(titles(), [null, "Jasmine pattern", "Jasmine pattern"]);
  forgetIds(record, ["claude-u4"]);
  assert.deepEqual(titles(), [null, null]);
  assert.equal((await readFile(file)).includes("Jasmine"), false);
  await writeFile(log, "\n" + first + second);
  await scan();
  assert.deepEqual(titles(), [null, null]);
  await appendFile(index, line({ id: "kiln", thread_name: "Earlier glaze", updated_at: at(6) }));
  await appendFile(
    log,
    say(6, "Continue") +
      line({ sessionId: id, type: "custom-title", customTitle: "Jasmine pattern" }),
  );
  await scan();
  assert.deepEqual(titles(), [null, null, null]);
  await appendFile(log, rename(7, "Jasmine pattern"));
  await scan();
  assert.deepEqual(titles(), [null, null, null]);
  assert.equal((await readFile(file)).includes("Jasmine"), false);
  assert.equal((await readFile(file)).includes("Earlier"), false);
  await appendFile(log, rename(8, "Later"));
  await scan();
  assert.deepEqual(titles(), [null, "Later", "Later"]);
});

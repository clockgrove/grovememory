import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { keptBriefs } from "../src/brief.ts";
import { holding } from "../src/holding.ts";
import { look } from "../src/hook.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, late, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("starts, compaction and copied logs receive their grants and permission-only news stays out", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "grant-hook-"));
  const logs = join(dir, "logs");
  await mkdir(logs);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ready = new Ready(dir);
  const record = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const permission = { all: false, sensitive: false };
  for (const { receivedAt: _, ...item } of [
    ...said("gate", 1, { text: "Inspect gates", permission }),
    ...said("later", 2, { text: "Inspect roofs", permission }),
    ...said("open", 2, {
      text: "Inspect hinges",
      words: "Everyone may inspect hinges",
      permission: { ...permission, all: true },
    }),
    ...said("cost", 2, { text: "Order paint", permission: { all: true, sensitive: true } }),
  ])
    await record.add(item);
  await record.add({
    ...late,
    id: "reading",
    kind: "reading",
    message: "claude-approved",
    by: "reader",
    decisions: [
      {
        sentence: "Inspect gates",
        words: "Go ahead",
        permission,
        lasts: "standing",
        holdsBack: false,
        applies: "everywhere",
        does: [],
      },
    ],
  });
  await ready.make(record);
  const openHolding = async () => holding(ready, keptBriefs({}));
  const read = async (session_id: string, source?: string) => {
    const news = await look(
      {
        session_id,
        hook_event_name: source ? "SessionStart" : "PostToolBatch",
        ...(source && { source }),
      },
      [logs],
      dir,
      async () => testRedactor(),
      { openHolding },
    );
    await news?.saved();
    return news?.text ?? "";
  };
  const log = async (sessionId: string, uuid: string, content: string, extra = {}) =>
    appendFile(
      join(logs, sessionId + ".jsonl"),
      JSON.stringify({
        uuid,
        sessionId,
        type: "user",
        timestamp: new Date(Date.now() + 5000).toISOString(),
        origin: { kind: "human" },
        message: { content },
        ...extra,
      }) + "\n",
    );
  await log("fork", "first", "Earlier", { forkedFrom: { sessionId: "a" }, timestamp: day(1) });
  const fork = await read("fork", "startup");
  assert.match(fork, /Inspect gates/);
  assert.doesNotMatch(fork, /Inspect roofs/);
  for (const source of ["startup", "compact", "resume"]) {
    const text = await read("a", source);
    assert.match(text, /Inspect gates/);
    assert.match(text, /Inspect roofs/);
  }
  await log("wide", "wide", "Earlier", { forkedFrom: { sessionId: "a" }, timestamp: day(2) });
  assert.match(await read("wide", "startup"), /Inspect roofs/);
  await log("narrow", "narrow", "Earlier", {
    forkedFrom: { sessionId: "wide" },
    timestamp: day(1),
  });
  const nested = await read("narrow", "startup");
  assert.match(nested, /Inspect gates/);
  assert.doesNotMatch(nested, /Inspect roofs/);
  const other = await read("b", "startup");
  assert.doesNotMatch(other, /Inspect gates|Inspect roofs/);
  assert.match(other, /Everyone may inspect hinges/);
  assert.match(other, /covers nothing else/);
  assert.match(other, /ASK FIRST.*Order paint/);
  await log("a", "approved", "Go ahead");
  await log("a", "different", "Keep the wall");
  const news = await read("b");
  assert.doesNotMatch(news, /Go ahead/);
  assert.match(news, /Keep the wall/);
  assert.equal(ready.permissionOnly("claude-approved"), true);
  assert.equal(ready.matters("claude-approved"), false);

  // A reading that finds no lasting decision still allows ordinary news.
  await record.add({
    ...late,
    id: "reread",
    kind: "reading",
    message: "claude-approved",
    replaces: ["reading"],
    by: "reader",
    decisions: [],
  });
  await ready.make(record);
  assert.equal(ready.permissionOnly("claude-approved"), false);
  assert.equal(ready.matters("claude-approved"), false);
});

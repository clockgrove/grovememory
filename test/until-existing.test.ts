import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { standings } from "../src/view.ts";
import { day, readingOf } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("existing reading and wait stay intact without another model call", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "existing-"));
  t.after(() => rm(folder, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(folder), testRedactor());
  const text = "Wait until Friday";
  await record.add({ kind: "message", id: "m", session: "shed", text, saidAt: day(1) });
  const wait = { lasts: "until", until: "Friday" } as const;
  for (const { receivedAt: _, ...item } of readingOf("m", [text])) {
    if (item.kind === "reading")
      await record.add({
        ...item,
        by: "reader d8",
        decisions: item.decisions.map((one) => ({ ...one, ...wait })),
      });
    if (item.kind === "decision") await record.add({ ...item, ...wait });
  }
  const before = await record.items();
  const { models, asked } = scripted({ writes: {} });
  await writeDecisions(record, search, models);
  assert.deepEqual(asked, []);
  assert.deepEqual(await record.items(), before);
  assert.equal(standings(before, { now: day(6) }).get("m-d1")?.state, "stale");
});

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeDays } from "../src/daily.ts";
import { createPageData } from "../src/page-data.ts";
import { emptyRecord } from "../src/page-made-up.ts";
import { FORMULA } from "../src/score.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { day, said, tap } from "./helpers/items.ts";

test("published weeks reach Score with their range, benefit day and decisions through a live outage", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "weeks-"));
  t.after(() => rm(root, { recursive: true }));
  const storage = new LocalFolder(root),
    usage = new Usage(storage, "feeder");
  const record = emptyRecord(() => new Date(day(8)));
  let now = new Date(day(9));
  const data = createPageData({
    record,
    now: () => now,
    isOn: async () => true,
    turn: async () => {},
    heard: async () => undefined,
    days: async () => {
      const files = await storage.list("daily");
      return Promise.all(files.map(async (file) => JSON.parse((await storage.read(file)) ?? "{}")));
    },
  });
  const overview = () => data.overview({ range: "7d" });
  assert.deepEqual(
    Object.values((await overview()).segments).map((x) => x.points),
    [null, null, null, null],
  );
  const cases = [];
  for (let i = 0; i < 20; i++) {
    const id = "raft-" + i;
    for (const item of [
      ...said(id, 1),
      tap(id, "still true", 2, { sampled: true }),
      tap(id, "outdated", 5),
    ]) {
      await record.add(item);
    }
    await usage.add({ kind: "acted", session: "dock", item: id, given: day(3), at: day(4) });
    cases.push({ id, good: true, day: "2031-04-08" });
  }
  const items = await record.items();
  await storage.create(
    "scores/weeks/2031-03-17.json",
    JSON.stringify({ week: "2031-03-17", version: FORMULA, value: 92, outOf: 100 }),
  );
  await writeDays(usage, items, "UTC", ["2031-04-09"], day(9));
  const partial = await overview();
  assert.equal(partial.score?.outOf, 60);
  assert.equal(partial.score?.value, 59);
  assert.equal(partial.segments.fresh.solid, 14);
  now = new Date(day(16));
  await writeDays(usage, items, "UTC", ["2031-04-16"], day(16), {
    benefit: "shown",
    shownOn: "2031-04-15",
    cases,
  });
  const full = await overview();
  assert.equal(full.score?.value, 100);
  assert.equal(full.score?.change, "About the same");
  assert.deepEqual(
    full.score?.lines[0]?.map((p) => [p.value, p.range, p.shownOn]),
    [
      [92, undefined, undefined],
      [59, { low: 59, high: 59 }, undefined],
      [100, { low: 100, high: 100 }, "2031-04-15"],
    ],
  );
  assert.ok(full.score);
  for (const examples of Object.values(full.score.examples)) {
    assert.equal(examples.length, 3);
    for (const { decision } of examples) {
      assert.ok(decision);
      assert.equal(full.scoreDecisions?.[decision]?.sentence, decision);
      assert.equal((await data.decision({ id: decision }))?.id, decision);
    }
  }
  now = new Date(day(17));
  const broken = await overview();
  assert.equal(broken.score?.limit?.reason, "silent");
  assert.equal(broken.score?.change, -53);
  assert.deepEqual(
    Object.values(broken.segments).map((x) => x.solid),
    [39, 0, 0, 0],
  );
});

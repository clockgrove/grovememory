import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cursorOf, itemsAt } from "../src/paging.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("a cursor issued while a slow add is redacting still selects the fast add", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "receipts-"));
  t.after(() => rm(dir, { recursive: true }));
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const redactor = testRedactor({
    names: async (text) => {
      if (text === "slow") {
        started.resolve();
        await release.promise;
      }
      return [];
    },
  });
  let now = day(1);
  const record = new MemoryRecord(new LocalFolder(dir), redactor, () => new Date(now));
  const add = (id: string) =>
    record.add({ id, text: id, kind: "addition", saidAt: day(1), applies: "everywhere" });
  const slow = add("slow");
  await started.promise;
  now = day(2);
  const fast = await add("fast");
  const cursor = cursorOf(await record.items(), now);
  now = day(3);
  release.resolve();
  const last = await slow;
  assert.deepEqual(itemsAt(await record.items(), cursor), { items: [fast], now: day(2) });
  assert.equal(fast?.receivedAt, day(2));
  assert.equal(last?.receivedAt, day(3));
});

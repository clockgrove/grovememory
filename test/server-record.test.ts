import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Checker } from "../src/check.ts";
import { MemoryRecord } from "../src/record.ts";
import { ServedRecord } from "../src/served-record.ts";
import { LocalFolder } from "../src/storage.ts";

test("legacy spending stays on disk for sync and erasure, outside the loaded record", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "served-"));
  t.after(() => rm(root, { recursive: true }));
  const files = new LocalFolder(root);
  const saidAt = "2099-01-01T00:00:00.000Z";
  const old = new MemoryRecord(files, new Checker(), () => new Date(saidAt));
  const spending = {
    kind: "spending" as const,
    id: "bill",
    saidAt,
    text: "",
    step: "read",
    did: 1,
    seconds: 1,
    models: [],
  };
  await old.add(spending);
  const record = await ServedRecord.open(
    files,
    new Checker(),
    async () => {},
    () => () => {},
  );
  assert.deepEqual(await record.items(), []);
  assert.deepEqual(
    (await record.summaries("")).map((item) => item.id),
    ["bill"],
  );
  assert.equal(await record.put({ ...spending, text: "revised" }), "changed");
  assert.deepEqual(await record.items(), []);
  assert.equal((await record.get("bill"))?.text, "revised");
  assert.notEqual(await record.get("bill"), await record.get("bill"));
  await record.add({ kind: "message", id: "letter", session: "trip", saidAt, text: "hello" });
  assert.deepEqual(
    (await record.summaries(saidAt)).map((item) => item.id),
    ["letter"],
  );
  // A newer writer can replace a file for which only the receipt time was cached.
  const read = files.read.bind(files);
  files.read = async (path) =>
    path.endsWith("/bill.md") ? "---\nversion: 2\n---\n\n" : read(path);
  assert.deepEqual(
    (await record.summaries("")).map((item) => item.id),
    ["letter"],
  );
  assert.deepEqual(record.skippedItems(), [{ id: "bill", why: "newer" }]);
  await assert.rejects(record.items({ requireComplete: true }), { name: "SkippedItem" });
  files.read = read;
  assert.deepEqual(
    (await record.items({ requireComplete: true })).map((item) => item.id),
    ["letter"],
  );
  assert.deepEqual(record.skippedItems(), []);
  await record.erase("bill");
  assert.equal(await old.get("bill"), undefined);
  assert.deepEqual(
    (await record.items()).map((item) => item.id),
    ["letter"],
  );
});

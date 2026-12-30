import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("one redo mark refreshes even a reader that missed several replacements", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "redo-"));
  t.after(() => rm(dir, { recursive: true }));
  const folder = new LocalFolder(dir);
  const open = () => new MemoryRecord(new LocalFolder(dir), testRedactor());
  const writer = open(),
    slow = open(),
    fast = open();
  const message = (id: string, text: string) => ({
    kind: "message" as const,
    id,
    text,
    session: "gate",
    saidAt: "2031-04-01T09:00:00.000Z",
  });
  for (const id of ["a", "b"]) await writer.add(message(id, "old"));
  for (const path of await folder.list("items"))
    await folder.create("redone/" + randomUUID(), path);
  const texts = async (record: MemoryRecord) => (await record.items()).map((item) => item.text);
  assert.deepEqual(await texts(slow), ["old", "old"]);
  assert.deepEqual(await texts(fast), ["old", "old"]);
  for (const id of ["a", "b"]) {
    assert.equal(await writer.put(message(id, "new")), "changed");
    assert.deepEqual(await texts(fast), ["new", id === "a" ? "old" : "new"]);
  }
  assert.deepEqual(await texts(slow), ["new", "new"]);
  assert.equal((await folder.list("redone")).length, 1);
});

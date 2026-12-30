import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { readBefore } from "../src/before.ts";
import type { NewMessage } from "../src/logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { day } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("before skips erased messages in the sample and the remaining work", async (t) => {
  await checkBefore(t, (record) => record.erase(["m1", "m4"]));
});

test("before finishes an interrupted erasure before sampling and pricing", async (t) => {
  class Stopping extends LocalFolder {
    override async remove() {
      throw new Error("Stopped before removal.");
    }
  }
  await checkBefore(t, async (record, path) => {
    await record.erase(["m4"]);
    const eraser = new MemoryRecord(new Stopping(path), testRedactor());
    await assert.rejects(eraser.erase(["m1"]), /Stopped before removal/);
  });
});

async function checkBefore(
  t: TestContext,
  erase: (record: MemoryRecord, path: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "before-"));
  t.after(() => rm(dir, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(join(dir, "record")), testRedactor());
  const usage = new Usage(new LocalFolder(join(dir, "usage")), "feeder");
  const messages: NewMessage[] = [1, 2, 3, 4].map((n) => ({
    id: `m${n}`,
    kind: "message",
    saidAt: day(n),
    session: "a",
    text: `Show shelf ${n}.`,
  }));
  for (const message of messages) {
    if (message.id === "m1" || message.id === "m4") await record.add(message);
  }
  await erase(record, join(dir, "record"));

  const { models } = scripted({ writes: {} });
  const settings = { record, usage, messages, models, search, repositories: new Map() };
  const chosen = { sessions: ["a"], timeZone: "UTC", now: day(5) };
  const { price } = await readBefore(settings, chosen, { sample: 1 });
  const saved = (await record.items()).filter((item) => item.kind === "message");
  assert.deepEqual(
    saved.map(({ id }) => id),
    ["m2"],
  );
  assert.deepEqual(
    price?.steps.filter(({ waiting }) => waiting).map(({ step, waiting }) => [step, waiting]),
    [
      ["messages", 1],
      ["decisions", 1],
    ],
  );

  const result = await readBefore(settings, chosen, { sample: 1, goOn: true });
  assert.equal(result.price, undefined);
  const { typed, from, to } = result.before ?? assert.fail("No numbers.");
  assert.deepEqual([typed, from, to], [2, "2031-04-02", "2031-04-03"]);
}

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Checker } from "../src/check.ts";
import type { Decision } from "../src/items.ts";
import { MemoryRecord } from "../src/record.ts";
import { ServedRecord } from "../src/served-record.ts";
import { LocalFolder } from "../src/storage.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function directory(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "generation-"));
  t.after(() => rm(dir, { recursive: true }));
  return dir;
}

const message = {
  kind: "message",
  id: "m0",
  session: "gate",
  saidAt: "2031-04-01T09:00:00.000Z",
  text: "Ask Juniper about the gate.",
} as const;

test("a running reader sees redo on get and refuses the old quote", async (t) => {
  const dir = await directory(t);
  const reader = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const writer = new MemoryRecord(new LocalFolder(dir), testRedactor({ remove: ["Juniper"] }));
  const original = { ...message, answering: "Should Juniper handle it?" };
  await reader.add(original);
  assert.equal((await reader.get(message.id))?.text, message.text);
  assert.deepEqual(await writer.redo([original]), { changed: 1, failures: {} });
  const current = await reader.get(message.id);
  assert.ok(current?.kind === "message");
  assert.match(current.text, /^Ask \[private:[a-f0-9]{10}\] about the gate\.$/);
  const quote = {
    words: "Ask Juniper",
    lasts: "standing",
    holdsBack: false,
    applies: "unknown",
    does: [],
  } satisfies Partial<Decision>;
  const from = { message: message.id, saidAt: message.saidAt, text: "Ask about the gate." };
  const decision = { ...from, ...quote, kind: "decision", id: "d" } as const;
  await assert.rejects(reader.add(decision), /no longer quotes/);
  assert.equal(await reader.get(decision.id), undefined);
  await assert.rejects(
    reader.add({
      ...from,
      kind: "reading",
      id: "r",
      by: "reader",
      decisions: [{ ...quote, sentence: from.text }],
    }),
    /no longer quotes/,
  );
  const fresh = { ...decision, words: current.text };
  await assert.rejects(reader.add({ ...fresh, accepted: original.answering }), /no longer quotes/);
  assert.ok(current.answering);
  assert.ok(await reader.add({ ...fresh, accepted: current.answering }));
});

test("one put keeps the other 199 items cached", async (t) => {
  const folder = new LocalFolder(await directory(t));
  const record = new MemoryRecord(folder, testRedactor());
  for (let i = 0; i < 200; i++) await record.add({ ...message, id: `m${i}` });
  assert.equal((await record.items()).length, 200);
  const reads: string[] = [];
  const read = folder.read.bind(folder);
  folder.read = (path) => {
    if (path.startsWith("items/")) reads.push(path);
    return read(path);
  };
  const text = "Ask [private:0123456789] about the gate.";
  assert.equal(await record.put({ ...message, text }), "changed");
  const items = await record.items();
  assert.equal(items.length, 200);
  assert.equal(items.find((item) => item.id === message.id)?.text, text);
  assert.equal(reads.filter((path) => !path.endsWith("/m0.md")).length, 0);
});

function interruptPublication(folder: LocalFolder) {
  const replace = folder.replace.bind(folder);
  folder.replace = async (path, value) => {
    if (path === "redone/current") {
      folder.replace = replace;
      throw new Error("Publication interrupted");
    }
    await replace(path, value);
  };
}

test("a second put after interrupted publication keeps unrelated items cached", async (t) => {
  const folder = new LocalFolder(await directory(t));
  const server = await ServedRecord.open(
    folder,
    new Checker(),
    async () => {},
    () => () => {},
  );
  for (let i = 0; i < 200; i++) await server.put({ ...message, id: `m${i}` });
  assert.equal((await server.items()).length, 200);
  const redacted = { ...message, text: "Ask [private:0123456789] about the gate." };
  interruptPublication(folder);
  await assert.rejects(server.put(redacted), /Publication interrupted/);
  assert.equal(await server.put(redacted), "same");
  assert.equal(await server.put({ ...redacted, id: "m1" }), "changed");
  await server.items();

  let unrelatedReads = 0;
  const read = folder.read.bind(folder);
  folder.read = (path) => {
    if (path.startsWith("items/") && !path.endsWith("/m2.md")) unrelatedReads++;
    return read(path);
  };
  assert.equal(await server.put({ ...redacted, id: "m2" }), "changed");
  assert.equal((await server.items()).length, 200);
  assert.equal(unrelatedReads, 0);
  assert.deepEqual(await folder.list("redone"), ["redone/current"]);
});

test("sync copies repaired decisions and readings with shorter private quotes", async (t) => {
  const dir = await directory(t);
  const local = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const server = await ServedRecord.open(
    new LocalFolder(await directory(t)),
    new Checker(),
    async () => {},
    () => () => {},
  );
  const original = { ...message, text: "Ask Juniper Vale about the gate." };
  const quote = {
    words: "Ask Juniper",
    lasts: "standing",
    holdsBack: false,
    applies: "unknown",
    does: [],
  } satisfies Partial<Decision>;
  const from = { message: message.id, saidAt: message.saidAt, text: "Ask about the gate." };
  const decision = { ...from, ...quote, kind: "decision", id: "d" } as const;
  const reading = {
    ...from,
    kind: "reading" as const,
    id: "r",
    by: "reader",
    decisions: [{ ...quote, sentence: from.text }],
  };
  for (const item of [original, decision, reading]) {
    assert.ok(await local.add(item));
    assert.equal(await server.put(item), "added");
  }
  const writer = new MemoryRecord(
    new LocalFolder(dir),
    testRedactor({ remove: ["Juniper Vale", "Juniper"] }),
  );
  assert.deepEqual(await writer.redo([original]), { changed: 3, failures: {} });
  const source = await local.get(message.id);
  assert.ok(source);
  assert.equal(await server.put(source), "changed");
  for (const id of ["d", "r"]) {
    const repaired = await local.get(id);
    assert.ok(repaired?.kind === "decision" || repaired?.kind === "reading");
    const words = repaired.kind === "decision" ? repaired.words : repaired.decisions[0]?.words;
    assert.ok(words);
    assert.match(words, /^Ask \[private:[a-f0-9]{10}\]$/);
    assert.ok(!source.text.includes(words));
    const receivedAt = (await server.get(id))?.receivedAt;
    assert.equal(await server.put(repaired), "changed");
    assert.deepEqual(await server.get(id), { ...repaired, receivedAt });
  }
});

test("publishing a generation cannot hide a concurrent replacement", async (t) => {
  const dir = await directory(t);
  const folder = new LocalFolder(dir);
  const first = new MemoryRecord(folder, testRedactor());
  const second = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const other = { ...message, id: "m1" };
  await first.add(message);
  await first.add(other);
  assert.equal((await first.get(other.id))?.text, other.text);
  const text = "Ask [private:0123456789] about the gate.";
  const replace = folder.replace.bind(folder);
  folder.replace = async (path, value) => {
    if (path === "redone/current") assert.equal(await second.put({ ...other, text }), "changed");
    await replace(path, value);
  };
  assert.equal(await first.put({ ...message, text }), "changed");
  assert.equal((await first.get(other.id))?.text, text);
  assert.deepEqual(
    (await first.items()).map((item) => item.text),
    [text, text],
  );
  assert.deepEqual(await folder.list("redone"), ["redone/current"]);
});

test("redo recovers an interrupted publication without rewriting the item", async (t) => {
  const dir = await directory(t);
  const reader = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const folder = new LocalFolder(dir);
  const writer = new MemoryRecord(folder, testRedactor({ remove: ["Juniper"] }));
  await reader.add(message);
  assert.equal((await reader.get(message.id))?.text, message.text);
  interruptPublication(folder);
  assert.deepEqual(await writer.redo([message]), { changed: 0, failures: { Error: 1 } });
  const written = await writer.get(message.id);
  const retry = new MemoryRecord(new LocalFolder(dir), testRedactor({ remove: ["Juniper"] }));
  assert.deepEqual(await retry.redo([message]), { changed: 0, failures: {} });
  const current = await reader.get(message.id);
  assert.ok(current);
  assert.match(current.text, /^Ask \[private:[a-f0-9]{10}\] about the gate\.$/);
  assert.deepEqual(written, current);
  assert.deepEqual(await reader.items(), [current]);
  assert.deepEqual(await folder.list("redone"), ["redone/current"]);
});

test("redo recovers a publication interrupted after another writer finishes", async (t) => {
  const dir = await directory(t);
  const folder = new LocalFolder(dir);
  const writer = new MemoryRecord(folder, testRedactor({ remove: ["Juniper"] }));
  const second = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const reader = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const other = { ...message, id: "m1", text: "Check the latch." };
  await second.add(message);
  await second.add(other);
  const replace = folder.replace.bind(folder);
  folder.replace = async (path, value) => {
    if (path.startsWith("items/")) {
      assert.equal(await second.put({ ...other, text: "Check the lock." }), "changed");
      assert.equal((await reader.get(message.id))?.text, message.text);
    }
    if (path === "redone/current") throw new Error("Publication interrupted");
    await replace(path, value);
  };
  assert.deepEqual(await writer.redo([message]), { changed: 0, failures: { Error: 1 } });
  const retry = new MemoryRecord(new LocalFolder(dir), testRedactor({ remove: ["Juniper"] }));
  assert.deepEqual(await retry.redo([message]), { changed: 0, failures: {} });
  assert.match(
    (await reader.get(message.id))?.text ?? "",
    /^Ask \[private:[a-f0-9]{10}\] about the gate\.$/,
  );
  assert.deepEqual(await folder.list("redone"), ["redone/current"]);
});

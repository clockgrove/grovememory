import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import type { Item } from "../src/items.ts";
import { openRecord } from "../src/open.ts";
import { past } from "../src/past.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, does, late, readingOf, retract, said, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const tools = {
  past_find: { query: "blue" },
  past_grep: { pattern: "blue" },
  past_read: { session: "kiln", at: day(1) },
  past_typed: {},
};
const names = Object.keys(tools) as (keyof typeof tools)[];
const grant = said(
  "grant",
  1,
  { permission: { all: false, sensitive: false }, text: "blue permit" },
  { session: "kiln" },
);
const blue = [
  ...said("blue", 2, { text: "blue glaze" }, { session: "kiln" }),
  readingOf("claude-u2", ["blue glaze"])[0]!,
];
const replacement = said("red", 3, { text: "Use red.", ...does("replaces", "blue", "yes") });
const marks = (text: string) =>
  text.match(
    /^No longer holds:\n> .*?(?:\n(?:Ended|Expired) at .*|\nReplaced at .* by\n> .*)?$/gm,
  ) ?? [];
const replaced = "No longer holds:\n> blue glaze\nReplaced at Apr 3, 2031, 9:00 AM by\n> Use red.";

async function setup(t: TestContext) {
  const { env, logs, settings } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  await mkdir(join(logs, "pots"));
  const rows = ["blue permit", "blue glaze"].map((content, i) =>
    JSON.stringify({
      uuid: ["u1", "u2"][i],
      timestamp: day(i + 1),
      sessionId: "kiln",
      origin: { kind: "human" },
      type: "user",
      message: { content },
    }),
  );
  await writeFile(join(logs, "pots/kiln.jsonl"), rows.join("\n") + "\n");
  await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" } });
  const memory = openRecord(env, testRedactor());
  const ready = new Ready(record);
  const db = join(record, "holding.db");
  async function add(writer: MemoryRecord, ...items: Item[]) {
    for (const { receivedAt: _, ...item } of items) {
      const source =
        item.kind === "message" ? item.id : item.kind === "decision" ? item.message : "";
      const id = source === "m-grant" ? "claude-u1" : source === "m-blue" ? "claude-u2" : undefined;
      await writer.add(
        id && item.kind === "message"
          ? { ...item, id }
          : id && item.kind === "decision"
            ? { ...item, message: id }
            : item,
      );
    }
    await writer.finishChanges();
  }
  const local = { ...env, GROVEMEMORY_TIME_ZONE: "UTC" };
  const call = async (name: keyof typeof tools = "past_typed", session = "fern") => {
    const answer = await past(name, tools[name], local, session);
    const text = answer.content[0]!.text;
    assert.equal(answer.isError, false, text);
    return text;
  };
  return { memory, add, ready, record, db, call, env };
}

test("ready 1 unchanged searches open no item files", async (t) => {
  const { memory, add, call, ready } = await setup(t);
  await add(memory, ...grant, ...blue, ...replacement);
  const reads = t.mock.method(LocalFolder.prototype, "read");
  const count = () =>
    reads.mock.calls.filter(({ arguments: [path] }) => path.startsWith("items/")).length;
  for (const name of names) {
    assert.doesNotMatch(await call(name), /blue permit/);
    assert.equal(count(), 0);
  }
  ready.delete();
  await call();
  assert.ok(count() > 0);
  reads.mock.resetCalls();
  await call();
  assert.equal(count(), 0);
});

test("ready 2 ordinary readings add no mark inputs while replacements still show", async (t) => {
  const { memory, add, call, ready } = await setup(t);
  await add(
    memory,
    ...blue,
    ...replacement,
    readingOf("m-red", ["Use red."])[0]!,
    ...said("green", 4),
    readingOf("m-green", ["green"])[0]!,
  );
  const input = await ready.past(memory);
  assert.deepEqual(input.marks.map((item) => item.id).sort(), [
    "blue",
    "claude-u2",
    "m-red",
    "red",
  ]);
  assert.deepEqual(marks(await call()), [replaced]);
});

test("ready 3 grants and marks for the original, a copy and a stranger", async (t) => {
  const { memory, add, call } = await setup(t);
  await add(
    memory,
    ...grant,
    ...blue,
    { ...late, kind: "copy", id: "fork", of: "kiln", session: "copy", until: day(1) },
    ...replacement,
  );
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-01") });
  for (const name of names)
    for (const session of ["kiln", "copy", "fern"]) {
      const text = await call(name, session);
      assert.equal(text.includes("blue permit"), session !== "fern");
      assert.deepEqual(marks(text), [replaced]);
    }
});

test("ready 4 the next call sees each write even without its completion callback", async (t) => {
  const { memory, add, call, record, ready } = await setup(t);
  await add(memory, ...blue, ...grant.slice(0, 1));
  const stopped = new MemoryRecord(
    new LocalFolder(record),
    testRedactor(),
    undefined,
    undefined,
    (item, writer, again) => {
      ready.changing(item, writer, again);
      return () => {};
    },
  );
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-01") });
  assert.doesNotMatch(await call(), /blue permit/);
  assert.match(await call("past_typed", "kiln"), /blue permit/);
  await add(stopped, grant[1]!);
  assert.doesNotMatch(await call(), /blue permit/);
  await add(stopped, ...replacement);
  assert.deepEqual(marks(await call()), [replaced]);
  await add(stopped, retract("red"));
  assert.deepEqual(marks(await call()), []);
  const correction = tap("blue", "outdated", 4);
  await add(stopped, correction);
  assert.deepEqual(marks(await call()), [
    "No longer holds:\n> blue glaze\nEnded at Apr 4, 2031, 9:00 AM.",
  ]);
  await add(stopped, retract(correction.id));
  assert.deepEqual(marks(await call()), []);
  await add(stopped, ...said("stop", 5, does("ends", "blue", "yes")));
  assert.deepEqual(marks(await call()), [
    "No longer holds:\n> blue glaze\nEnded at Apr 5, 2031, 9:00 AM.",
  ]);
});

test("ready 5 missing, damaged and obsolete copies never expose grants, unreadable items fail closed", async (t) => {
  const { memory, add, call, record, ready, db, env } = await setup(t);
  await add(memory, ...grant, ...blue);
  for (const spoil of ["missing", "data", "version", "file"]) {
    await ready.make(memory);
    if (spoil === "missing") ready.delete();
    else if (spoil === "file") await writeFile(db, "x".repeat(5000));
    else {
      using store = new DatabaseSync(db);
      if (spoil === "version") store.exec("PRAGMA user_version=0");
      else if (store.prepare("SELECT 1 FROM sqlite_schema WHERE name='past'").get())
        store.exec("UPDATE past SET data='[]'");
    }
    assert.doesNotMatch(await call(), /blue permit/);
  }
  ready.delete();
  await ready.make(memory);
  const path = (await new LocalFolder(record).list("items")).find((path) =>
    path.endsWith("/grant.md"),
  )!;
  await chmod(join(record, path), 0);
  const answer = await past("past_typed", {}, env, "fern");
  assert.equal(answer.isError, true);
  assert.match(answer.content[0]!.text, /Could not check permissions in the local record\./);
  assert.doesNotMatch(answer.content[0]!.text, /blue permit/);
});

test("ready 6 read-only search with and without holding.db", async (t) => {
  const { memory, add, call, record, db } = await setup(t);
  await add(memory, ...grant, ...blue);
  await chmod(db, 0o400);
  for (const present of [true, false]) {
    if (!present) await rm(db);
    await chmod(record, 0o500);
    try {
      const text = await call();
      assert.match(text, /blue glaze/);
      assert.doesNotMatch(text, /blue permit/);
    } finally {
      await chmod(record, 0o700);
    }
  }
});

test("ready 7 redo and erase remove the old text even from free pages", async (t) => {
  const { memory, add, db, env } = await setup(t);
  const elm = said("elm", 1, { text: "Use Elmwood." });
  await add(
    memory,
    ...elm,
    ...said("oak", 2, { text: "Use Oakwood." }),
    tap("elm", "outdated", 3),
    tap("oak", "outdated", 4),
  );
  {
    using store = new DatabaseSync(db, { readOnly: true });
    if (store.prepare("SELECT 1 FROM sqlite_schema WHERE name='past'").get()) {
      const data = String(store.prepare("SELECT data FROM past").get()?.data);
      assert.match(data, /Elmwood/);
      assert.match(data, /Oakwood/);
    }
  }
  const changed = openRecord(env, testRedactor({ names: ["Elmwood"] }));
  await changed.redo([elm[0]!]);
  assert.equal((await readFile(db)).includes("Elmwood"), false);
  await memory.erase("m-oak");
  assert.equal((await readFile(db)).includes("Oakwood"), false);
});

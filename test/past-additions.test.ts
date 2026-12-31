import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import type { Item } from "../src/items.ts";
import { past } from "../src/past.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, does, late, readingOf, retract, said, shown, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const permission = { all: false, sensitive: false };
const permit = "Use the round kiln.";
const message = "claude-clay";

async function setup(t: TestContext) {
  const { env, settings, logs } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  await mkdir(join(logs, "pots"));
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    [permit, "Use red clay."]
      .map((content, i) =>
        JSON.stringify({
          uuid: i ? "red" : "clay",
          timestamp: day(i + 1),
          sessionId: "kiln",
          origin: { kind: "human" },
          type: "user",
          message: { content },
        }),
      )
      .join("\n") + "\n",
  );
  await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" } });
  const files = new LocalFolder(record);
  // A writer that hasn't refreshed holding.db.
  const memory = new MemoryRecord(files, testRedactor());
  const ready = new Ready(record);
  async function add(...items: Item[]) {
    for (const { receivedAt: _, ...item } of items) assert.ok(await memory.add(item));
  }
  await add(
    { ...late, kind: "message", id: message, session: "kiln", text: permit, saidAt: day(1) },
    {
      ...late,
      kind: "message",
      id: "claude-red",
      session: "kiln",
      text: "Use red clay.",
      saidAt: day(2),
    },
    ...readingOf("claude-red", ["Use red clay."], true),
  );
  await ready.make(memory);
  const reads = t.mock.method(LocalFolder.prototype, "read");
  const opened = () =>
    reads.mock.calls
      .flatMap(({ arguments: [path] }) =>
        path.startsWith("items/") ? [basename(path, ".md")] : [],
      )
      .sort();
  async function lookup(session = "fern") {
    reads.mock.resetCalls();
    const result = await past("past_typed", {}, env, session);
    assert.equal(result.isError, false, result.content[0]!.text);
    return result.content[0]!.text;
  }
  return { env, record, ready, files, memory, add, opened, lookup, reads };
}

for (const [entry, readOnly] of [
  ["1", false],
  ["6", true],
] as const)
  test(`addition ${entry} only new item files are opened (read-only ${readOnly})`, async (t) => {
    const { record, add, opened, lookup } = await setup(t);
    const db = join(record, "holding.db");
    const batches: Item[][] = [
      [{ ...late, id: "fern", kind: "message", session: "kiln", text: "Choose a shelf." }],
      [
        {
          ...late,
          id: "extract",
          kind: "extract",
          session: "kiln",
          until: day(3),
          messages: ["fern"],
          decisions: [],
        },
      ],
      [{ ...late, id: "bill", kind: "spending", step: "read", models: [], did: 1, seconds: 1 }],
      readingOf("fern", ["Top shelf.", "Lower shelf."]),
    ];
    const outstanding: string[] = [];
    for (const batch of batches) {
      await add(...batch);
      outstanding.push(...batch.map((i) => i.id));
      if (readOnly) {
        await chmod(db, 0o400);
        await chmod(record, 0o500);
      }
      try {
        assert.match(await lookup(), /Use red clay/);
        assert.deepEqual(opened(), outstanding.sort());
        if (!readOnly) outstanding.length = 0;
        await lookup();
        assert.deepEqual(opened(), outstanding);
      } finally {
        if (readOnly) {
          await chmod(record, 0o700);
          await chmod(db, 0o600);
        }
      }
    }
  });

test("addition 3 permissions, changes and rereadings agree with full reads", async (t) => {
  const { ready, add, lookup } = await setup(t);
  const [reading, decision] = readingOf(message, [permit]);
  assert.ok(reading?.kind === "reading" && decision?.kind === "decision");
  reading.decisions[0]!.permission = permission;
  decision.permission = permission;
  const old = "claude-red-first-d1";
  const correction = tap(old, "outdated", 5);
  const batches: Item[][] = [
    [reading],
    [decision],
    [{ ...late, kind: "copy", id: "fork", of: "kiln", session: "copy", until: day(1) }],
    said("new", 3, does("replaces", old, "yes")),
    [retract("new")],
    said("stop", 4, does("ends", old, "yes")),
    [shown(old, "stop", "happened", "yes")],
    [correction],
    [retract(correction.id)],
    readingOf("claude-red", ["Use clay again."]),
  ];
  for (const batch of batches) {
    await add(...batch);
    const result = await lookup();
    assert.ok(!result.includes(permit));
    ready.delete();
    assert.equal(result, await lookup());
    if (batch[0]?.kind === "copy") assert.ok((await lookup("copy")).includes(permit));
  }
});

test("addition 4 changed, redacted, erased and unreadable items force strict reads", async (t) => {
  const { memory, record, files, lookup, opened, env, reads, add } = await setup(t);
  const [grant] = readingOf(message, [permit]);
  assert.ok(grant?.kind === "reading");
  grant.decisions[0]!.permission = permission;
  await add(grant);
  await add({ ...late, kind: "message", id: "anchor", session: "kiln", text: "Start." });
  const verify = async () => {
    assert.ok(!(await lookup()).includes(permit));
    assert.deepEqual(
      opened(),
      (await files.list("items")).map((path) => basename(path, ".md")).sort(),
    );
  };
  await lookup();
  const path = async (id: string) =>
    join(record, (await files.list("items")).find((p) => p.endsWith("/" + id + ".md"))!);
  await chmod(await path("claude-red"), 0o400);
  await verify();
  const changed = new MemoryRecord(files, testRedactor({ names: ["clay"] }));
  await changed.redo([
    { kind: "message", id: "claude-red", session: "kiln", saidAt: day(2), text: "Use red clay." },
  ]);
  await verify();
  await memory.erase("claude-red");
  await verify();
  await chmod(await path(grant.id), 0);
  reads.mock.resetCalls();
  const result = await past("past_typed", {}, env, "fern");
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /Could not check permissions/);
  assert.ok(!result.content[0]!.text.includes(permit));
  assert.deepEqual(opened(), ["anchor", grant.id]);
});

test("addition 1 a private permission arriving during CLI startup is included in the check", async (t) => {
  const { ready, files, env, record, add, opened, reads, lookup } = await setup(t);
  const [reading, decision] = readingOf(message, [permit]);
  assert.ok(reading?.kind === "reading" && decision?.kind === "decision");
  assert.ok(!(await lookup()).includes(permit));
  await add(reading);
  assert.ok((await lookup()).includes("> " + permit));
  assert.deepEqual(opened(), [reading.id]);
  await add({ ...late, kind: "message", id: "earlier", session: "kiln", text: "Turn the wheel." });
  reads.mock.resetCalls();
  const { extendPast } = await import("../src/past-copy.ts");
  const prepared = files.pastStamps();
  assert.ok(prepared);
  decision.permission = permission;
  // The writer may open the source while redacting the new decision.
  assert.deepEqual(opened(), []);
  await add(decision);
  reads.mock.resetCalls();
  const result = await past("past_typed", {}, env, "fern", undefined, {
    record,
    result: Promise.resolve(prepared),
    save: (batch) => extendPast(join(record, "holding.db"), batch),
  });
  assert.equal(result.isError, false);
  assert.ok(!result.content[0]!.text.includes(permit));
  assert.deepEqual(opened(), [decision.id, "earlier"].sort());
  assert.equal(await lookup(), result.content[0]!.text);
  assert.deepEqual(opened(), []);
  ready.delete();
  assert.equal(await lookup(), result.content[0]!.text);
});

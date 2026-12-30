import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect, connected, switches } from "../src/connect.ts";
import { look } from "../src/hook.ts";
import { messagesAfter, messagesFrom } from "../src/logs.ts";
import { openRecord } from "../src/open.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("off messages stay out of fresh imports and hook news after resume", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "switch-"));
  t.after(() => rm(root, { recursive: true }));
  const settings = join(root, "settings");
  await connect(settings, "bay", true);
  const path = join(root, "bay.jsonl");
  const rows = ["before", "private", "after"].map((content, n) => ({
    type: "user",
    sessionId: "bay",
    uuid: "row" + n,
    timestamp: new Date(1000 + n).toISOString(),
    origin: { kind: "human" },
    message: { content },
  }));
  await writeFile(
    path,
    [
      rows[0],
      rows[1],
      { ...rows[1], uuid: "copy", sessionId: "fork", forkedFrom: { sessionId: "bay" } },
      {
        ...rows[1],
        type: "assistant",
        message: { content: [{ type: "text", text: "private response" }] },
      },
      rows[2],
    ]
      .map((row) => JSON.stringify(row) + "\n")
      .join(""),
  );
  const prompt = () =>
    look(
      { session_id: "bay", hook_event_name: "UserPromptSubmit" },
      [root],
      settings,
      async () => testRedactor(),
      { instructions: "Use the memory." },
    );
  await (await switches(settings)).apply([{ id: "bay", revision: "one", on: false }], 1001);
  assert.equal(await prompt(), undefined);
  assert.deepEqual(await connected(settings), [{ session: "bay" }]);
  await (await switches(settings)).apply([{ id: "bay", revision: "two", on: true }], 1002);
  assert.ok(await prompt());
  const { allows } = await switches(settings);
  assert.equal(allows("other", 1001), true);
  for (const messages of [
    (await messagesFrom(path, 0, { allows })).messages,
    await messagesAfter(path, 0, { allows }),
  ]) {
    assert.deepEqual(
      messages.map((one) => one.text),
      ["before", "after"],
    );
    assert.ok(!JSON.stringify(messages).includes("private"));
  }
});

test("a switched-off prompt skips the hook lookup", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "skip-"));
  t.after(() => rm(settings, { recursive: true }));
  await (await switches(settings)).apply([{ id: "bay", revision: "one", on: false }], 1001);
  const skipped = t.mock.fn();
  await look(
    { session_id: "bay", hook_event_name: "UserPromptSubmit" },
    [],
    settings,
    async () => testRedactor(),
    { skipped },
  );
  assert.equal(skipped.mock.callCount(), 1);
});

test("compaction while switched off leaves instructions due on resume", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "compact-"));
  t.after(() => rm(settings, { recursive: true }));
  const prompt = (compact = false) =>
    look(
      {
        session_id: "bay",
        ...(compact
          ? { hook_event_name: "SessionStart", source: "compact" }
          : { hook_event_name: "UserPromptSubmit" }),
      },
      [],
      settings,
      async () => testRedactor(),
      { instructions: "Use the memory." },
    );
  const initial = await prompt();
  assert.ok(initial);
  await initial.saved();
  const local = await switches(settings);
  await local.apply([{ id: "bay", revision: "one", on: false }], 1001);
  assert.equal(await prompt(true), undefined);
  await local.apply([{ id: "bay", revision: "two", on: true }], 1002);
  const resumed = await prompt();
  assert.equal(resumed?.text, "Use the memory.");
  await resumed.saved();
  assert.equal(await prompt(), undefined);
});

test("repeat redaction preserves the answer across an off period", async (t) => {
  const { redactAgain } = await import("../src/redact-again.ts");
  const root = await mkdtemp(join(tmpdir(), "again-"));
  t.after(() => rm(root, { recursive: true }));
  const settings = join(root, "settings");
  await connect(settings, "bay", true);
  const local = await switches(settings);
  await local.apply([{ id: "bay", revision: "one", on: false }], 1001);
  await local.apply([{ id: "bay", revision: "two", on: true }], 1002);
  const path = join(root, "bay.jsonl");
  await writeFile(
    path,
    ["visible", "private", "after"]
      .map(
        (text, n) =>
          JSON.stringify({
            type: n === 2 ? "user" : "assistant",
            uuid: "row" + n,
            sessionId: "bay",
            timestamp: new Date(1000 + n).toISOString(),
            origin: { kind: "human" },
            message: { content: n === 2 ? text : [{ type: "text", text }] },
          }) + "\n",
      )
      .join(""),
  );
  const [message] = (await messagesFrom(path, 0, { allows: local.allows })).messages;
  assert.ok(message);
  const env = { GROVEMEMORY_DIR: join(root, "record") };
  await openRecord(env, testRedactor()).add(message);
  const record = openRecord(env, testRedactor({ remove: ["after"] }));
  assert.deepEqual(await redactAgain(record, [root], settings), { changed: 1, failures: {} });
});

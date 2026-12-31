import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { historyFile, scanHistory } from "../src/history-store.ts";
import type { Decision, Item } from "../src/items.ts";
import { openRecord } from "../src/open.ts";
import { past } from "../src/past.ts";
import { day, does, readingOf, said, shown, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const tools = {
  past_find: { query: "glaze" },
  past_grep: { pattern: "glaze" },
  past_read: { session: "kiln", at: day(1) },
  past_typed: {},
} as const;

async function setup(t: TestContext) {
  const { logs, settings, env } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  await mkdir(join(logs, "pots"));
  const rows = ["blue glaze", "blue glaze", "blue glaze"].map((text, i) => ({
    uuid: "u" + (i + 1),
    timestamp: day(i + 1),
    sessionId: "kiln",
    origin: { kind: "human" },
    type: i === 1 ? "assistant" : "user",
    message: { content: i === 1 ? [{ type: "text", text }] : text },
  }));
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
  await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" } });
  const local = { ...env, GROVEMEMORY_TIME_ZONE: "America/Chicago" };
  async function add(...items: Item[]) {
    const memory = openRecord(local, testRedactor());
    for (const { receivedAt: _, ...item } of items) await memory.add(item);
    for (const item of items) {
      if (item.kind !== "message" || !item.id.startsWith("claude-")) continue;
      const { receivedAt: _, ...reading } = readingOf(
        item.id,
        items.flatMap((one) =>
          one.kind === "decision" && one.message === item.id ? [one.text] : [],
        ),
      )[0]!;
      await memory.add(reading);
    }
    await memory.finishChanges();
  }
  async function call(name: keyof typeof tools = "past_typed", session?: string) {
    const answer = await past(name, tools[name], local, session);
    const text = answer.content[0]!.text;
    assert.equal(answer.isError, false, text);
    return text;
  }
  return { add, call, file: historyFile(record) };
}

const names = Object.keys(tools) as (keyof typeof tools)[];
const source = "claude-u3";
const message = said("blue", 3, {}, { id: source, session: "kiln", text: "blue glaze" })[0]!;
function decision(id: string, text: string, more: Partial<Decision> = {}): Decision {
  const { message = source, ...rest } = more;
  const item = said(id, 3, { text, ...rest })[1]!;
  assert.equal(item.kind, "decision");
  return { ...item, message };
}
const blue = decision("blue", "Use blue.");
const green = said("green", 4, { text: "Use green.", ...does("replaces", "blue", "yes") });
const mark = "No longer holds:\n> Use blue.\nReplaced at Apr 4, 2031, 4:00 AM by\n> Use green.";
const marks = (text: string): string[] =>
  text.match(
    /^No longer holds:\n> .*?(?:\n(?:Ended|Expired) at .*|\nReplaced at .* by\n> .*)?$/gm,
  ) ?? [];

test("marks 1 replacements, endings and deadlines in all four answers", async (t) => {
  const { add, call } = await setup(t);
  await add(
    message,
    blue,
    decision("matte", "Use matte."),
    decision("wait", "Wait.", {
      lasts: "until",
      until: "noon",
      untilAt: "2031-04-06T17:00:00.000Z",
    }),
    decision("coat", "Add a coat."),
    tap("coat", "outdated", 7),
    ...green,
    ...said("stop", 5, does("ends", "matte", "yes")),
  );
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(8)) });
  for (const name of names)
    assert.deepEqual(marks(await call(name)).sort(), [
      "No longer holds:\n> Add a coat.\nEnded at Apr 7, 4:00 AM.",
      mark.replace(", 2031", ""),
      "No longer holds:\n> Use matte.\nEnded at Apr 5, 4:00 AM.",
      "No longer holds:\n> Wait.\nExpired at Apr 6, 12:00 PM.",
    ]);
});

test("marks 2 only the changed sentence on its exact source", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-01") });
  const { add, call } = await setup(t);
  await add(message, blue, decision("matte", "Keep matte."), ...green);
  const text = await call();
  assert.deepEqual(marks(text), [mark]);
  assert.ok(
    text.includes("Apr 3, 2031, 4:00 AM claude-code kiln · person · typed\n" + mark + "\n"),
  );
  assert.doesNotMatch(text, /Keep matte/);
});

test("marks 3 the next lookup sees a replacement without a history write", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-01") });
  const { add, call, file } = await setup(t);
  await add(message, blue);
  const before = await readFile(file);
  assert.deepEqual(marks(await call()), []);
  await add(...green);
  assert.deepEqual(marks(await call()), [mark]);
  assert.deepEqual(await readFile(file), before);
});

test("marks 4 private replacements give no details", async (t) => {
  const { add, call } = await setup(t);
  await add(
    message,
    blue,
    decision("matte", "Use matte."),
    ...said("private", 4, {
      text: "Private grant.",
      permission: { all: false, sensitive: false },
      ...does("replaces", "blue", "yes"),
    }),
    ...said("sensitive", 5, {
      text: "Sensitive grant.",
      permission: { all: true, sensitive: true },
      ...does("replaces", "matte", "yes"),
    }),
  );
  for (const name of names) {
    const text = await call(name);
    assert.deepEqual(marks(text).sort(), [
      "No longer holds:\n> Use blue.",
      "No longer holds:\n> Use matte.",
    ]);
    assert.doesNotMatch(text, /grant|Apr [45],/);
  }
  assert.ok(marks(await call("past_typed", "a")).includes("No longer holds:\n> Use blue."));
});

test("marks 5 agent words neither receive nor cause marks", async (t) => {
  const { add, call } = await setup(t);
  await add(
    message,
    decision("wait", "Wait.", { lasts: "until", until: "dry" }),
    ...said("dry", 4, {}, { answering: "blue glaze", answeringAt: day(4) }),
    shown("wait", "dry", "happened", "yes"),
    // Even a record linking a decision to the assistant row cannot give it authority.
    said("first", 1, {}, { id: "claude-u1" })[0]!,
    decision("first", "Keep blue.", { message: "claude-u1", saidAt: day(1) }),
    said("agent", 2, {}, { id: "claude-said-u2-0" })[0]!,
    decision("agent", "Use red.", {
      message: "claude-said-u2-0",
      saidAt: day(2),
      ...does("replaces", "first", "yes"),
    }),
    ...said("later", 5, does("ends", "agent", "yes")),
  );
  for (const name of names) {
    const text = await call(name);
    if (name !== "past_typed") assert.match(text, /agent · said\n> blue glaze/);
    assert.deepEqual(marks(text), []);
  }
});

test("marks 6 all tools still return plain history without a record", async (t) => {
  const { call } = await setup(t);
  for (const name of names) {
    const text = await call(name);
    assert.match(text, /person · typed\n> blue glaze/);
    assert.match(text, /Check what_holds/);
    assert.deepEqual(marks(text), []);
  }
});

test("marks 4 private endings withhold dates", async (t) => {
  const { add, call } = await setup(t);
  await add(
    message,
    blue,
    decision("wait", "Wait.", { lasts: "until", until: "dry" }),
    ...said("grant", 4, {
      lasts: "once",
      permission: { all: false, sensitive: false },
      does: [...does("replaces", "wait", "yes").does, ...does("ends", "blue", "yes").does],
    }),
  );
  assert.deepEqual(marks(await call()).sort(), [
    "No longer holds:\n> Use blue.",
    "No longer holds:\n> Wait.",
  ]);
});

test("marks 1 session evidence keeps due work past the deadline", async (t) => {
  const { add, call } = await setup(t);
  await add(
    message,
    decision("coat", "Add a coat when dry.", { lasts: "until", until: "dry", untilAt: day(5) }),
    ...said("dry", 4, {}, { answering: "Dry now.", answeringAt: day(4) }),
    shown("coat", "dry", "happened", "due"),
  );
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(6)) });
  assert.deepEqual(marks(await call()), []);
});

test("marks 5 session adoption of a leaning cannot displace it", async (t) => {
  const { add, call } = await setup(t);
  await add(
    said("blue", 1, {}, { id: "claude-u1", session: "kiln", text: "blue glaze" })[0]!,
    decision("blue", "Use blue.", { message: "claude-u1", saidAt: day(1) }),
    message,
    decision("idea", "Perhaps green.", { lasts: "leaning", ...does("replaces", "blue") }),
    ...said("next", 4, {}, { answering: "I used green.", answeringAt: day(4) }),
    decision("idea-up", "Use green.", {
      message: "m-next",
      saidAt: day(4),
      does: [...does("replaces", "idea").does, ...does("replaces", "blue", "yes").does],
    }),
    shown("idea", "next", "taken up"),
  );
  for (const name of names) assert.deepEqual(marks(await call(name)), [], name);
});

test("marks 1 later taps preserve the time of displacement", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-01") });
  const { add, call } = await setup(t);
  await add(
    ...said("old", 1, { text: "Use green." }),
    message,
    decision("blue", "Use blue.", does("replaces", "old", "yes")),
    tap("old", "still true", 5),
    tap("old", "still true", 7),
  );
  const expected = [
    "No longer holds:\n> Use blue.\nReplaced at Apr 5, 2031, 4:00 AM by\n> Use green.",
  ];
  assert.deepEqual(marks(await call()), expected);
  await add(tap("old", "outdated", 9));
  assert.deepEqual(marks(await call()), expected);
});

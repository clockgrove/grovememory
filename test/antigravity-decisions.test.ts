import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { unread } from "../src/decide.ts";
import { messagesAfter, messagesFrom, messagesIn } from "../src/logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { saveCopy, saveMessages, saveRewind } from "../src/save-logs.ts";
import { LocalFolder } from "../src/storage.ts";
import { standings } from "../src/view.ts";
import { day, readingOf } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

const row = (step_index: number, type: string, content: string, extra: object = {}) =>
  JSON.stringify({
    step_index,
    created_at: day(step_index),
    type,
    content,
    source: "MODEL",
    status: "DONE",
    ...extra,
  }) + "\n";
const input = (n: number, text: string, extra: object = {}) =>
  row(n, "USER_INPUT", `<USER_REQUEST>\n${text}\n</USER_REQUEST>metadata`, {
    source: "USER_EXPLICIT",
    ...extra,
  });
async function logs(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "orchard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const brain = join(root, "brain");
  const record = new MemoryRecord(new LocalFolder(join(root, "record")), testRedactor());
  async function log(conversationId: string, steps: string, typed: string[]) {
    const path = join(brain, conversationId, ".system_generated/logs/transcript_full.jsonl");
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, steps);
    for (const display of typed)
      await appendFile(
        join(root, "history.jsonl"),
        JSON.stringify({
          conversationId,
          display,
          timestamp: Date.parse(day(2)),
          workspace: "/garden/terrace",
        }) + "\n",
      );
    return path;
  }
  return { root, brain, record, log };
}

test("Antigravity reads only confirmed terminal messages with their reply and choice, once", async (t) => {
  const { root, log, brain, record } = await logs(t);
  const prompt = "Choose bulbs";
  const path = await log(
    "bed",
    row(1, "PLANNER_RESPONSE", "What should we grow?") +
      input(2, prompt) +
      row(3, "PLANNER_RESPONSE", "", {
        tool_calls: [{ name: "ask_question", args: { questions: [{ question: "Which bulbs?" }] } }],
      }) +
      row(4, "GENERIC", "A1: Tulips") +
      input(5, "hook", { source: "SYSTEM_SDK" }) +
      input(6, "system", { source: "SYSTEM" }) +
      input(7, "unclear", { source: null }) +
      input(8, "script") +
      input(9, prompt),
    [prompt, "hook", "system", "unclear"],
  );
  await log("helper", input(2, prompt), [prompt]);
  await log("script", input(2, prompt), []);
  {
    using db = new DatabaseSync(join(root, "conversation_summaries.db"));
    db.exec(
      "CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,parent_conversation_id TEXT); INSERT INTO conversation_summaries VALUES ('helper','Bulbs','[]','bed')",
    );
  }
  const messages = await messagesIn([brain]);
  assert.deepEqual(
    messages.map((m) => [m.session, m.text, m.answering, m.answeringAt]),
    [
      ["bed", prompt, "What should we grow?", day(1)],
      ["bed", "[picked] A1: Tulips", "Which bulbs?", day(3)],
    ],
  );
  assert.deepEqual(await messagesAfter(path, 0, { withoutTerminal: true }), []);
  assert.deepEqual(
    (await messagesAfter(path, 0, { allows: (_, at) => at >= Date.parse(day(2)) }))[0]?.answering,
    undefined,
  );
  const { end } = await messagesFrom(path, 0);
  assert.deepEqual((await messagesFrom(path, end)).messages, []);
  await log("bed", "", ["script"]);
  assert.deepEqual(
    (await messagesFrom(path, end)).messages.map((m) => m.text),
    ["script"],
  );
  assert.equal((await saveMessages(record, messages.values())).added, 2);
  assert.equal((await saveMessages(record, messages.values())).added, 0);
  assert.deepEqual(
    unread(await record.items())
      .map((m) => m.text)
      .sort(),
    [prompt, "[picked] A1: Tulips"],
  );
});

test("Antigravity forks save only new steps and a rewind displaces a decision already read", async (t) => {
  const { root, log, brain, record } = await logs(t);
  const path = await log(
    "bed",
    row(1, "PLANNER_RESPONSE", "How wide?") + input(2, "Use two rows"),
    ["Use two rows"],
  );
  await mkdir(join(root, "conversations"));
  {
    using db = new DatabaseSync(join(root, "conversations", "copy.db"));
    db.exec(
      "CREATE TABLE parent_references(parent_conversation_id TEXT); INSERT INTO parent_references VALUES ('bed')",
    );
  }
  const fork = await log("copy", input(3, "Plant today"), ["Plant today"]);
  await saveCopy(record, fork);
  const { messages, end } = await messagesFrom(path, 0);
  const all = await messagesIn([brain]);
  assert.deepEqual(
    all.map((m) => m.text),
    ["Use two rows", "Plant today"],
  );
  await saveMessages(record, all.values());
  assert.deepEqual(
    (await record.items()).filter((i) => i.kind === "copy").map((i) => [i.session, i.of]),
    [["copy", "bed"]],
  );
  const earlier = messages[0]!;
  for (const item of readingOf(earlier.id, [earlier.text])) await record.add(item);
  assert.equal(standings(await record.items()).size, 1);
  await log(
    "bed",
    row(3, "PLANNER_RESPONSE", "Old reply") + input(2, "Use three rows", { created_at: day(4) }),
    ["Use three rows"],
  );
  const { messages: later } = await messagesFrom(path, end, {
    rewound: (id, at) => saveRewind(record, id, at),
  });
  assert.deepEqual(
    later.map((m) => [m.text, m.answering]),
    [["Use three rows", "How wide?"]],
  );
  assert.deepEqual(
    (await messagesIn([brain])).map((m) => m.text),
    ["Plant today", "Use three rows"],
  );
  await saveMessages(record, later.values());
  for (const item of readingOf(later[0]!.id, [later[0]!.text])) await record.add(item);
  assert.deepEqual(
    [...standings(await record.items()).values()].map((s) => s.decision.text),
    ["Use three rows"],
  );
});

test("An Antigravity prompt awaiting a permission reading stays in its own session", async (t) => {
  const { root, log, brain } = await logs(t);
  await log("bed", input(2, "Inspect the shed"), ["Inspect the shed"]);
  const record = join(root, "record");
  await scanHistory({ roots: [brain], settings: root, record, readers: 1, decisionsSince: "" });
  const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: root };
  const typed = async (session: string) =>
    (await past("past_typed", { harness: "antigravity" }, env, session)).content[0]!.text;
  assert.match(await typed("bed"), /Inspect the shed/);
  assert.doesNotMatch(await typed("barn"), /Inspect the shed/);
});

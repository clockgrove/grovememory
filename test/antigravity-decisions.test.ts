import { look } from "../src/hook.ts";
import { createSaver } from "../src/saving.ts";
import { watchLogs } from "../src/watch.ts";
import { feedRun } from "./helpers/feed.ts";
import { scripted, search } from "./helpers/models.ts";
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { unread, writeDecisions } from "../src/decide.ts";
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

test("Antigravity search finds both wordings after a first-scan rewind and permission checks", async (t) => {
  const { root, brain, log, record } = await logs(t);
  const first = "Use two rows",
    last = "Use three rows";
  await log("bed", input(1, first) + input(1, last, { created_at: day(2) }), [first, last]);
  const { run } = await feedRun(t, { folders: [brain], openRecord: () => record });
  const saver = createSaver(run, { read() {}, interrupt: () => false, requestRound() {} });
  t.after(saver.stop);
  saver.ask();
  await saver.over();
  const path = join(root, "record");
  await scanHistory({
    roots: [brain],
    settings: root,
    record: path,
    readers: 1,
    decisionsSince: "",
  });
  const typed = async () =>
    (
      await past(
        "past_typed",
        { harness: "antigravity" },
        { GROVEMEMORY_DIR: path, GROVEMEMORY_CONFIG_DIR: root },
        "barn",
      )
    ).content[0]!.text;
  assert.doesNotMatch(await typed(), /Use two rows/);
  const { models } = scripted({
    writes: { [first]: [{ sentence: first }], [last]: [{ sentence: last }] },
  });
  await writeDecisions(record, search, models);
  const result = await typed();
  assert.match(result, /Use three rows/);
  assert.match(result, /Use two rows/);
  assert.deepEqual(
    [...standings(await record.items()).values()].map((s) => s.decision.text),
    [last],
  );
});

test("Antigravity rewinds keep unread and confirmed permissions private", async (t) => {
  const { root, brain, log, record } = await logs(t);
  const grant = "You may wipe the shed";
  const path = await log("bed", input(1, grant), [grant]);
  const { messages, end } = await messagesFrom(path, 0);
  await saveMessages(record, messages.values());
  await log("bed", input(1, "Only sweep the shed", { created_at: day(2) }), [
    "Only sweep the shed",
  ]);
  await messagesFrom(path, end, { rewound: (id, at) => saveRewind(record, id, at) });
  const folder = join(root, "record");
  await scanHistory({
    roots: [brain],
    settings: root,
    record: folder,
    readers: 1,
    decisionsSince: "",
  });
  const typed = async (session: string) =>
    (
      await past(
        "past_typed",
        { harness: "antigravity" },
        { GROVEMEMORY_DIR: folder, GROVEMEMORY_CONFIG_DIR: root },
        session,
      )
    ).content[0]!.text;
  assert.doesNotMatch(await typed("barn"), /wipe the shed/);
  const { models } = scripted({
    writes: { [grant]: [{ sentence: grant, permission: { all: "no", sensitive: "no" } }] },
    permissionCheck: { attributed: "yes", granted: "yes", all: "no", sensitive: "no" },
  });
  await writeDecisions(record, search, models);
  assert.ok(
    (await record.items()).some((one) => one.kind === "decision" && one.permission?.all === false),
  );
  assert.match(await typed("bed"), /wipe the shed/);
  assert.doesNotMatch(await typed("barn"), /wipe the shed/);
  assert.equal(standings(await record.items()).size, 0);
});

test("Antigravity terminal history wakes the saver without transcript growth", {
  timeout: 10000,
}, async (t) => {
  const { root, brain, log, record } = await logs(t);
  const text = "Add mint";
  const path = await log("bed", input(1, text), []);
  const { run } = await feedRun(t, { folders: [brain], openRecord: () => record });
  const saver = createSaver(run, { read() {}, interrupt: () => false, requestRound() {} });
  t.after(saver.stop);
  saver.ask();
  await saver.over();
  assert.deepEqual(unread(await record.items()), []);
  const event = Promise.withResolvers<void>();
  t.after(
    watchLogs(
      [brain],
      (changed) => {
        if (changed === path) {
          saver.changed(changed);
          event.resolve();
        }
      },
      event.reject,
    ),
  );
  await appendFile(
    join(root, "history.jsonl"),
    JSON.stringify({ conversationId: "bed", display: text }) + "\n",
  );
  await event.promise;
  await saver.over();
  assert.deepEqual(
    unread(await record.items()).map((m) => m.text),
    [text],
  );
});

test("Antigravity hook advances past unmatched logs and wakes only on new evidence", async (t) => {
  const { root, brain, log } = await logs(t);
  await mkdir(brain);
  const check = async (source?: "compact") => {
    const news = await look(
      { session_id: "gate", hook_event_name: source ? "SessionStart" : "UserPromptSubmit", source },
      [brain],
      root,
      async () => testRedactor(),
    );
    await news?.saved();
    return news?.text ?? "";
  };
  await check();
  const request = (n: number, text: string) =>
    input(n, text, { created_at: "2099-01-01T00:00:00Z" });
  const script = await log("batch", request(1, "Script"), []);
  const helper = await log("helper", request(1, "Helper"), ["Helper"]);
  {
    using db = new DatabaseSync(join(root, "conversation_summaries.db"));
    db.exec(
      "CREATE TABLE conversation_summaries(conversation_id TEXT,parent_conversation_id TEXT); INSERT INTO conversation_summaries VALUES ('helper','bed')",
    );
  }
  const bed = await log("bed", request(1, "Expanded") + request(2, "Add mint"), ["Add mint"]);
  await appendFile(
    join(root, "history.jsonl"),
    JSON.stringify({ conversationId: "bed", type: "slash", display: "/plan" }) + "\n",
  );
  const late = await log("late", request(1, "Plant ivy"), []);
  assert.match(await check(), /Add mint/);
  const state = async () => JSON.parse(await readFile(join(root, "looks/gate.json"), "utf8"));
  const first = await state();
  for (const path of [script, helper, bed, late])
    assert.equal(first.done[path], (await stat(path)).size);
  assert.deepEqual(first.terminal.retry, { [script]: 0, [bed]: 0, [late]: 0 });
  assert.equal(await check(), "");
  await appendFile(bed, row(3, "MODEL_RESPONSE", "The bed is ready"));
  assert.equal(await check(), "");
  assert.equal((await state()).done[bed], (await stat(bed)).size);
  await log("late", "", ["Plant ivy"]);
  const next = await check();
  assert.match(next, /Plant ivy/);
  assert.doesNotMatch(next, /Script|Helper|Expanded|Add mint/);
  assert.deepEqual((await state()).terminal.retry, { [script]: 0, [bed]: 0 });
  assert.equal(await check(), "");

  assert.match(await check("compact"), /Add mint/);
  assert.doesNotMatch(await check("compact"), /Add mint/);
  await log("bed", request(4, "Add sage"), ["Add sage"]);
  const fresh = await check();
  assert.match(fresh, /Add sage/);
  assert.doesNotMatch(fresh, /Add mint/);
});

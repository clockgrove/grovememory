import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { historyFile, scanHistory } from "../src/history-store.ts";
import { copyIn, filesOf, messagesIn } from "../src/logs.ts";
import { servePast } from "../src/past-page.ts";
import type { PastName } from "../src/past-tools.ts";
import { past } from "../src/past.ts";

const at = (n: number) => new Date(Date.UTC(2031, 3, 1, 0, 0, n)).toISOString();
const step = (n: number, type: string, content: string, extra: object = {}) =>
  JSON.stringify({
    step_index: n,
    created_at: at(n),
    type,
    source: "MODEL",
    status: "DONE",
    content,
    ...extra,
  }) + "\n";
const input = (n: number, text: string, source = "USER_EXPLICIT") =>
  step(
    n,
    "USER_INPUT",
    "<USER_REQUEST>\n" +
      text +
      "\n</USER_REQUEST>\n<ADDITIONAL_METADATA>private details</ADDITIONAL_METADATA>",
    { source },
  );
const terminal = (display: string, type?: string) =>
  JSON.stringify({
    display,
    type,
    timestamp: Date.parse(at(1)),
    workspace: "/garden/terrace",
    conversationId: "bud",
  }) + "\n";
test("Antigravity search sees terminal requests, questions, calls and rewinds once", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "agy-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const brain = join(settings, "brain");
  const record = join(settings, "record");
  const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings };
  const scan = () =>
    scanHistory({ settings, roots: [brain], record, readers: 1, decisionsSince: "" });
  const call = async (name: PastName, args: object = {}) => {
    const answer = await past(name, { harness: "antigravity", ...args }, env, "bud");
    const result = answer.content[0]!.text;
    assert.equal(answer.isError, false, result);
    return result;
  };
  async function log(id: string, body: string) {
    const path = join(brain, id, ".system_generated", "logs", "transcript_full.jsonl");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    await writeFile(join(dirname(path), "transcript.jsonl"), body);
    return path;
  }
  const file = await log(
    "bud",
    input(1, "choose seedlings") +
      input(2, "hook", "SYSTEM_SDK") +
      input(3, "system", "SYSTEM") +
      step(4, "PLANNER_RESPONSE", "Inspecting soil", {
        tool_calls: [{ name: "run_command", args: { CommandLine: "inspect ground" } }],
      }) +
      step(5, "GENERIC", "clay found", { exit_code: 2 }) +
      step(6, "PLANNER_RESPONSE", "", {
        tool_calls: [
          {
            name: "ask_question",
            args: { questions: [{ question: "Which variety?", options: ["Rye", "Oats"] }] },
          },
        ],
      }) +
      step(7, "GENERIC", "A1: Rye") +
      input(8, "script only") +
      input(9, "shell only") +
      input(10, "slash only"),
  );
  const child = await log(
    "sprout",
    input(1, "child request") + step(2, "PLANNER_RESPONSE", "helper reply"),
  );
  const batch = await log("batch", input(1, "choose seedlings"));
  await writeFile(
    join(settings, "history.jsonl"),
    terminal("choose seedlings") +
      terminal("shell only", "shell") +
      terminal("slash only", "slash") +
      terminal("system") +
      terminal("hook"),
  );
  {
    using db = new DatabaseSync(join(settings, "conversation_summaries.db"));
    db.exec(`CREATE TABLE conversation_summaries(conversation_id TEXT,title TEXT,workspace_uris TEXT,parent_conversation_id TEXT);
 INSERT INTO conversation_summaries VALUES ('bud','Winter crops','["file:///garden/nursery"]',NULL),('sprout','Small plants','[]','bud')`);
  }
  await mkdir(join(settings, "conversations"));
  const original = "00000000-0000-4000-a000-000000000001";
  {
    using db = new DatabaseSync(join(settings, "conversations", "bud.db"));
    db.exec("CREATE TABLE parent_references(idx INTEGER PRIMARY KEY,data BLOB)");
    db.prepare("INSERT INTO parent_references VALUES(0,?)").run(Buffer.from("\n$" + original));
  }
  assert.deepEqual(await copyIn(file), { session: "bud", of: original, until: at(1) });
  assert.deepEqual((await filesOf({ roots: [brain] })).sort(), [file, child, batch].sort());
  await scan();
  await appendFile(file, step(4, "PLANNER_RESPONSE", "Rewound soil", { created_at: at(11) }));
  await scan();
  assert.equal(await scan(), 0);
  const typed = await call("past_typed");
  assert.match(typed, /antigravity "Winter crops"/);
  assert.match(typed, /choose seedlings/);
  assert.match(typed, /Which variety\?/);
  assert.match(typed, /Rye/);
  assert.doesNotMatch(
    typed,
    /metadata|USER_REQUEST|script only|shell only|slash only|child request|private details|hook|system/i,
  );
  assert.equal(typed.match(/choose seedlings/g)?.length, 1);
  const found = await call("past_find", { query: "seedlings", project: "nursery" });
  assert.match(found, /antigravity "Winter crops"/);
  const grep = await call("past_grep", { pattern: "clay found" });
  assert.match(grep, /antigravity "Winter crops"/);
  assert.match(grep, /clay found/);
  const read = await call("past_read", { entry: Number(/#(\d+)/.exec(grep)![1]), session: "bud" });
  assert.match(read, /antigravity "Winter crops"/);
  assert.match(read, /inspect ground/);
  assert.match(read, /clay found/);
  assert.match(read, /Rewound soil/);
  assert.doesNotMatch(
    await call("past_grep", { pattern: "Rewound", harness: "codex" }),
    /Rewound soil/,
  );
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  const rows = db.prepare("SELECT kind,body,failed FROM entries ORDER BY at").all();
  assert.deepEqual(
    rows.filter((row) => row.kind === "said").map((row) => row.body),
    ["helper reply", "Inspecting soil", "Rewound soil"],
  );
  assert.deepEqual(
    rows.filter((row) => row.kind === "typed").map((row) => row.body),
    ["choose seedlings", "A1: Rye"],
  );
  assert.equal(rows.find((row) => row.kind === "run")?.failed, 1);
  const { url, server } = await servePast(env);
  t.after(() => {
    server.close();
  });
  assert.match(await (await fetch(url)).text(), /<option>antigravity<\/option>/);
});

test("late terminal history promotes a prompt once without either Antigravity database", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "agy-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const brain = join(settings, "brain");
  const record = join(settings, "record");
  const folder = join(brain, "bud", ".system_generated", "logs");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "transcript_full.jsonl"),
    input(1, "plant bulbs") + input(2, "plant bulbs"),
  );
  await writeFile(join(settings, "conversation_summaries.db"), "incompatible");
  const scan = () => scanHistory({ settings, roots: [brain], record, readers: 1 });
  await scan();
  const rows = () => {
    using db = new DatabaseSync(historyFile(record), { readOnly: true });
    return db
      .prepare("SELECT kind,project FROM entries ORDER BY at")
      .all()
      .map((r) => [r.kind, r.project]);
  };
  assert.deepEqual(rows(), [
    ["message", ""],
    ["message", ""],
  ]);
  await writeFile(join(settings, "history.jsonl"), terminal("plant bulbs"));
  await scan();
  assert.deepEqual(rows(), [
    ["typed", "terrace"],
    ["message", "terrace"],
  ]);
});

async function transcript(t: TestContext, body: string, history = "") {
  const settings = await mkdtemp(join(tmpdir(), "agy-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const brain = join(settings, "brain");
  const record = join(settings, "record");
  const folder = join(brain, "bud", ".system_generated", "logs");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "transcript_full.jsonl"), body);
  await writeFile(join(settings, "history.jsonl"), history);
  const scan = () => scanHistory({ settings, roots: [brain], record, readers: 1 });
  await scan();
  const rows = () => {
    using db = new DatabaseSync(historyFile(record), { readOnly: true });
    return db
      .prepare("SELECT kind,body,project,helper,answering FROM entries ORDER BY rowid")
      .all();
  };
  return { settings, scan, rows };
}

test("late Antigravity summaries update old replies and commands", async (t) => {
  const { settings, scan, rows } = await transcript(
    t,
    step(1, "PLANNER_RESPONSE", "looking", {
      tool_calls: [{ name: "run_command", args: { CommandLine: "inspect ground" } }],
    }) + step(2, "GENERIC", "done"),
  );
  assert.equal(rows().length, 2);
  {
    using db = new DatabaseSync(join(settings, "conversation_summaries.db"));
    db.exec(`CREATE TABLE conversation_summaries(conversation_id TEXT,workspace_uris TEXT,parent_conversation_id TEXT);
      INSERT INTO conversation_summaries VALUES ('bud','["file:///garden/nursery"]','tree')`);
  }
  await scan();
  assert.deepEqual(
    rows().map((r) => [r.kind, r.project, r.helper]),
    [
      ["said", "nursery", "bud"],
      ["run", "nursery", "bud"],
    ],
  );
});

test("Antigravity dialog answers survive slash commands and transformed terminal displays", async (t) => {
  const ask = (n: number) =>
    step(n, "PLANNER_RESPONSE", "", {
      tool_calls: [{ name: "ask_question", args: { questions: [{ question: "Which crop?" }] } }],
    }) + step(n + 1, "GENERIC", "A1: Rye");
  for (const [request, history] of [
    ["/plan it", terminal("/plan it", "slash")],
    ["expanded", terminal("short")],
  ] as const) {
    const { settings, rows } = await transcript(t, input(1, request) + ask(2), history);
    assert.deepEqual(
      (await messagesIn([join(settings, "brain")])).map(({ text, answering }) => [text, answering]),
      [["[picked] A1: Rye", "Which crop?"]],
    );
    assert.deepEqual(
      rows().map((r) => [r.kind, r.body, r.answering]),
      [
        ["message", request, null],
        ["typed", "A1: Rye", "Which crop?"],
      ],
    );
  }
  const batch = await transcript(t, input(1, "script") + ask(2));
  assert.equal(
    batch.rows().some((r) => r.kind === "typed"),
    false,
  );
  await writeFile(join(batch.settings, "history.jsonl"), terminal("script"));
  await batch.scan();
  assert.deepEqual(
    batch
      .rows()
      .map((r) => [r.kind, r.body])
      .sort(),
    [
      ["typed", "A1: Rye"],
      ["typed", "script"],
    ],
  );
});

test("Antigravity rewinds restore the reply preceding the edited step", async (t) => {
  const { rows } = await transcript(
    t,
    input(1, "first") +
      step(2, "PLANNER_RESPONSE", "reply A") +
      input(3, "second") +
      step(4, "PLANNER_RESPONSE", "reply B") +
      input(3, "edited"),
    terminal("first") + terminal("second") + terminal("edited"),
  );
  assert.deepEqual(
    rows().map((r) => [r.body, r.answering]),
    [
      ["first", null],
      ["reply A", null],
      ["second", "reply A"],
      ["reply B", null],
      ["edited", "reply A"],
    ],
  );
});

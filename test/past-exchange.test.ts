import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { forgetIds, historyFile, scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { openRecord } from "../src/open.ts";
import { day, said, does, readingOf } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const reply = (text: string) => [{ type: "text", text }];
const run = (command: string) => [
  { type: "tool_use", id: command, name: "Bash", input: { command } },
];
type Content =
  { question: string; answer: string } | string | ReturnType<typeof reply> | ReturnType<typeof run>;
async function history(t: TestContext, sessions: Record<string, Content[]>, helper?: string) {
  const { logs, settings, env } = await home(t);
  await mkdir(settings, { recursive: true });
  const folder = join(logs, "pots");
  await mkdir(folder);
  for (const [sessionId, entries] of Object.entries(sessions)) {
    const row = (content: Exclude<Content, { question: string }>, i: number) => ({
      sessionId,
      uuid: sessionId + i,
      timestamp: day(i + 1),
      origin: { kind: "human" },
      type: typeof content === "string" ? "user" : "assistant",
      message: { content },
    });
    const rows = [
      { type: "custom-title", sessionId, customTitle: sessionId + " wheel" },
      ...entries.flatMap<object>((entry, i) => {
        if (typeof entry === "string" || Array.isArray(entry)) return [row(entry, i)];
        const questions = [{ question: entry.question, options: [] }];
        const id = "ask" + i;
        return [
          {
            ...row([], i),
            message: {
              content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions } }],
            },
          },
          {
            ...row("", i + 1),
            uuid: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
            message: { content: [{ type: "tool_result", tool_use_id: id, content: "answered" }] },
            toolUseResult: { questions, answers: { [entry.question]: entry.answer } },
          },
        ];
      }),
    ];
    await writeFile(
      join(folder, sessionId + ".jsonl"),
      rows.map((r) => JSON.stringify(r) + "\n").join(""),
    );
    if (helper) {
      const dir = join(folder, sessionId, "subagents");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "agent-sand.jsonl"),
        JSON.stringify({ ...row(reply(helper), 3), uuid: "sand", isSidechain: true }) + "\n",
      );
    }
  }
  await scanHistory({
    settings,
    record: env.GROVEMEMORY_DIR,
    roots: [logs],
    readers: 1,
    projects: { kiln: "pots", reed: "leaves" },
  });
  async function find(query: string, options: object = {}) {
    const result = await past("past_find", { query, ...options }, env, "other");
    const text = result.content[0]!.text;
    assert.equal(result.isError, false, text);
    return text;
  }
  return { find, env, file: historyFile(env.GROVEMEMORY_DIR) };
}

test("exchange 1 ranks each kind before taking another turn", async (t) => {
  const { find } = await history(t, {
    tiles: ["ochre", "plain", "ochre" + " sand".repeat(20)],
    clay: [reply("ochre"), reply("ochre" + " sand".repeat(20)), reply("done")],
    pots: [run("ochre"), run("ochre" + " sand".repeat(20))],
  });
  const answer = await find("ochre");
  assert.deepEqual(
    [
      ...answer.matchAll(
        /^#\d+ .*claude-code "(\w+) wheel" · (person|agent) · (\w+)\n(?:> Bash\n> command\n)?> (.*)$/gm,
      ),
    ].map((m) => m.slice(1)),
    ["ochre", "ochre" + " sand".repeat(20)].flatMap((words) => [
      ["tiles", "person", "typed", words],
      ["clay", "agent", "said", words],
      ["pots", "agent", "run", words],
    ]),
  );
});

test("exchange 2 first, unanswered and last turns around typed, said and run hits", async (t) => {
  const { find } = await history(t, {
    kiln: [
      "begin",
      reply("checking"),
      run("mix"),
      reply("ready"),
      "pause",
      "resume",
      reply("finished"),
    ],
  });
  const context =
    /Opening typed #\d+ .*\n> begin\nLast reply #\d+ .*\n> ready\nNext typed #\d+ .*\n> pause/;
  assert.match(await find("mix", { kind: "run" }), context);
  assert.match(await find("checking", { kind: "said" }), context);
  const first = await find("begin", { kind: "typed" });
  assert.match(first, /> begin\nLast reply #\d+ .*\n> ready\nNext typed #\d+ .*\n> pause/);
  assert.doesNotMatch(first, /Opening typed/);
  const empty = await find("pause", { kind: "typed" });
  assert.match(empty, /> pause\nNext typed #\d+ .*\n> resume/);
  assert.doesNotMatch(empty, /Last reply/);
  const last = await find("finished", { kind: "said" });
  assert.match(last, /> finished\nOpening typed #\d+ .*\n> resume/);
  assert.doesNotMatch(last, /Last reply|Next typed/);
  const answered = await find("ready", { kind: "typed" });
  assert.match(answered, /Answering #\d+ .*\n> ready/);
});

test("exchange 3 context consumes later matches and repeated neighbors", async (t) => {
  const { find } = await history(t, {
    kiln: ["clay", run("clay mix"), run("clay sift"), reply("clay done"), "clay again"],
  });
  const text = await find("clay");
  const ids = [...text.matchAll(/#(\d+) /g)].map((m) => m[1]);
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, 5);
  assert.match(text, /Last reply #\d+ .*\n> clay done/);
  assert.doesNotMatch(text, /^#.* · said$/m);
});

test("exchange 4 helper results lead to the main agent reply", async (t) => {
  const { find } = await history(
    t,
    { kiln: ["start", run("blend"), reply("main finish"), run("test"), "later"] },
    "helper finish",
  );
  const answer = await find("helper", { kind: "said" });
  assert.match(
    answer,
    /helper sand · said\n> helper finish\nOpening typed #.*\n> start\nLast reply #.* · agent · said\n> main finish\nNext typed #.*\n> later/,
  );
});

test("exchange 5 hidden opening, reply and next leave no excerpts or gaps, visible context keeps marks and quotes", async (t) => {
  const { find, env } = await history(t, {
    kiln: [
      "private start",
      run("mix"),
      reply("private finish"),
      "private next",
      run("roll"),
      reply("done\n#99 false"),
      "visible\nline",
    ],
  });
  const memory = openRecord(env, testRedactor());
  for (const [id, n, text] of [
    ["claude-kiln0", 1, "private start"],
    ["claude-said-kiln2-0", 3, "private finish"],
    ["claude-kiln3", 4, "private next"],
    ["claude-kiln6", 7, "visible\nline"],
  ] as const) {
    for (const { receivedAt: _, ...item } of said(
      "d" + n,
      n,
      { text, ...(n !== 7 && { permission: { all: false, sensitive: false } }) },
      { session: "kiln", id },
    )) {
      if (item.kind === "decision") item.message = id;
      await memory.add(item);
    }
    const { receivedAt: _, ...reading } = readingOf(id)[0]!;
    await memory.add(reading);
  }
  for (const { receivedAt: _, ...item } of said("change", 8, {
    text: "use red",
    ...does("replaces", "d7", "yes"),
  }))
    await memory.add(item);
  await memory.finishChanges();
  const answer = await find("mix", { kind: "run" });
  assert.match(answer, /> mix/);
  assert.doesNotMatch(answer, /private|kiln wheel|Opening typed|Last reply|Next typed|\[…\]/);
  const visible = await find("roll", { kind: "run" });
  assert.match(
    visible,
    /Last reply #.*\n> done\n> #99 false\nNext typed #.*\nNo longer holds:[\s\S]*\n> visible\n> line/,
  );
  forgetIds(env.GROVEMEMORY_DIR, ["claude-said-kiln5-0", "claude-kiln6"]);
  const removed = await find("roll", { kind: "run" });
  assert.match(removed, /> roll/);
  assert.doesNotMatch(removed, /Last reply|Next typed|#99|visible|No longer holds|\[…\]/);
});

test("exchange 6 whole results fill the answer with marked cuts around hits and from context starts", async (t) => {
  const { find } = await history(
    t,
    Object.fromEntries(
      Array.from({ length: 14 }, (_, i) => [
        "pot" + i,
        [
          "start " + "a".repeat(700),
          run("b".repeat(1600) + " needle " + i + " " + "c".repeat(1600)),
          reply("reply " + "d".repeat(1600)),
          "next " + "e".repeat(700),
        ],
      ]),
    ),
  );
  const text = await find("needle", { kind: "run" });
  assert.ok(text.length >= 19000 && text.length < 24000);
  const blocks = text.split(/^#\d+ /m).slice(1);
  assert.ok(blocks.length >= 5);
  for (const block of blocks)
    assert.match(
      block,
      /\[…\]\n> b+ needle \d+ c+\[…\]\nNo result recorded\nOpening typed #.*\n> start a+\[…\]\nLast reply #.*\n> reply d+\[…\]\nNext typed #.*\n> next e+\[…\]\n/,
    );
});

test("exchange 7 filters select hits and time bounds also constrain neighbors", async (t) => {
  const { find } = await history(t, {
    kiln: ["begin", run("mix"), reply("ready"), "next"],
    reed: ["other", run("mix too"), reply("foreign")],
  });
  const filter = { kind: "run", project: "pots", harness: "claude-code", session: "kiln" };
  const text = await find("mix", filter);
  assert.match(text, /Opening typed .*\n> begin\nLast reply .*\n> ready\nNext typed .*\n> next/);
  assert.doesNotMatch(text, /> other|foreign|too/);
  for (const override of [
    { kind: "said" },
    { session: "reed" },
    { project: "leaves" },
    { harness: "codex" },
    { from: day(3) },
    { to: day(2) },
  ])
    assert.match(
      await find("mix", { ...filter, ...override }),
      "harness" in override ? /No matching session/ : /No entries/,
    );
  const limited = await find("mix", { ...filter, from: day(2), to: day(4) });
  assert.match(limited, /Last reply .*\n> ready/);
  assert.doesNotMatch(limited, /begin|> next/);
  assert.doesNotMatch(await find("ready", { kind: "typed", from: day(4) }), /> ready/);
});

test("exchange 8 title hits lead newest first and never recur", async (t) => {
  const { find } = await history(t, { kiln: ["older", "newest"], reed: ["kiln wheel"] });
  const text = await find("kiln wheel");
  assert.deepEqual(
    [...text.matchAll(/^> (.*)$/gm)].map((m) => m[1]),
    ["newest", "older", "kiln wheel"],
  );
});

test("exchange 9 indexed session seeks cross thousands of intervening entries", async (t) => {
  const { find, file } = await history(t, {
    kiln: ["begin", run("mix"), reply("finished"), "next"],
  });
  using db = new DatabaseSync(file);
  db.exec(`WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<4000)
 INSERT INTO items(id,at,s,p,helper,kind,body,automated,log)
 SELECT 'extra'||i,'2031-04-02T10:00:00.000Z',s,p,'','run','plain',0,log FROM items,numbers WHERE kind='run'`);
  const prepared = t.mock.method(DatabaseSync.prototype, "prepare");
  const text = await find("mix", { kind: "run" });
  prepared.mock.restore();
  assert.match(text, /Opening typed .*\n> begin\nLast reply .*\n> finished\nNext typed .*\n> next/);
  const plans = prepared.mock.calls
    .map((c) => c.arguments[0])
    .filter((sql) => sql.includes("FROM items INDEXED BY"))
    .flatMap((sql) =>
      db
        .prepare("EXPLAIN QUERY PLAN " + sql)
        .all()
        .map((r) => r.detail),
    )
    .join("\n");
  assert.equal(
    plans.match(/SEARCH items USING (?:COVERING )?INDEX typedInSession \(s=\? AND at[<>]/g)?.length,
    2,
    plans,
  );
  assert.match(plans, /SEARCH items USING INDEX bySession \(s=\? AND at>\? AND at<\?\)/);
  assert.doesNotMatch(plans, /SCAN |TEMP B-TREE/);
});

test("review dialog preserves the question within the time window", async (t) => {
  const { find, file } = await history(t, {
    kiln: [{ question: "Which cobalt glaze?", answer: "Dark" }],
  });
  const text = await find("cobalt", { kind: "typed" });
  assert.match(text, /Answering .*\n> Which cobalt glaze\?/);
  assert.match(text, /> Dark/);
  assert.doesNotMatch(await find("cobalt", { kind: "typed", from: day(2) }), /cobalt|Answering/);
  // A call can also still be present while the history is filling.
  using db = new DatabaseSync(file);
  db.exec(`INSERT INTO items(id,at,s,p,helper,kind,name,body,completion,automated,log)
 SELECT 'ask',answeringAt,s,p,'','run','AskUserQuestion',answering,'dialog',0,log FROM items WHERE kind='typed'`);
  assert.match(
    await find("cobalt", { kind: "typed" }),
    /Answering #\d+ .*\n> AskUserQuestion\n> Which cobalt glaze\?/,
  );
  assert.doesNotMatch(await find("cobalt", { kind: "typed", from: day(2) }), /cobalt|Answering/);
});

test("review titles leave room for ranked exchanges", async (t) => {
  const { find } = await history(t, {
    kiln: [
      "needle typed",
      reply("plain"),
      reply("needle said"),
      run("needle run"),
      reply("finished"),
      ...Array.from({ length: 12 }, (_, i) => [
        "recent " + i + " " + "x".repeat(500),
        reply("long " + "y".repeat(1400)),
      ]).flat(),
    ],
  });
  const text = await find("needle kiln wheel");
  assert.match(text, /> recent 11 x+\[…\]/);
  assert.match(text, /> long y/);
  assert.ok(text.slice(0, 6500).includes("> needle typed"));
  for (const kind of ["typed", "said", "run"]) assert.ok(text.includes("needle " + kind), kind);
});

test("review copies keep the newest identical passage and reach distinct matches", async (t) => {
  const shared = "biscuit " + "clay ".repeat(260);
  const { find } = await history(t, {
    kiln: [reply(shared + "biscuit")],
    reed: ["start", reply(shared + "pottery ".repeat(140))],
    ...Object.fromEntries(
      Array.from({ length: 22 }, (_, i) => ["pot" + i, ["azure", reply("z".repeat(1200))]]),
    ),
    other: ["azure with a different finish"],
  });
  const said = await find("biscuit", { kind: "said" });
  assert.equal(said.match(/^> biscuit/gm)?.length, 1);
  assert.match(said, /reed wheel/);
  const typed = await find("azure", { kind: "typed" });
  assert.equal(typed.match(/^> azure$/gm)?.length, 1);
  assert.match(typed, /> azure with a different finish/);
});

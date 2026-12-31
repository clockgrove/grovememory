import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { historyFile, scanHistory } from "../src/history-store.ts";
import { find } from "../src/past-find.ts";

const said = (text: string) => [{ type: "text", text }];
const run = (command: string) => [
  { type: "tool_use", id: command, name: "Bash", input: { command } },
];
type Content = string | ReturnType<typeof said> | ReturnType<typeof run>;
async function setup(t: TestContext, ...sessions: [string, Content[]][]) {
  const root = await mkdtemp(join(tmpdir(), "find-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const settings = join(root, "settings"),
    record = join(root, "record");
  const roots = ["projects", "sessions", "session-state"].map((dir) => join(root, dir));
  const folder = join(roots[0]!, "kiln");
  await mkdir(settings);
  await mkdir(folder, { recursive: true });
  let n = 0;
  for (const [title, lines] of sessions) {
    const sessionId = "kiln" + n;
    const rows = [
      { type: "custom-title", sessionId, customTitle: title },
      ...lines.map((content) => ({
        uuid: "u" + ++n,
        timestamp: new Date(Date.UTC(2031, 0, 1, 0, n)).toISOString(),
        sessionId,
        origin: { kind: "human" },
        type: typeof content === "string" ? "user" : "assistant",
        message: { content },
      })),
    ];
    await writeFile(
      join(folder, sessionId + ".jsonl"),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
  }
  await scanHistory({ roots, settings, record, readers: 1, projects: {} });
  const db = new DatabaseSync(historyFile(record), { readOnly: true });
  t.after(() => db.close());
  const ctx = {
    hidden: new Set<string>(),
    marks: new Map<string, string[]>(),
    local: (at: string) => at.slice(11, 16),
    omitted: false,
    omit() {
      this.omitted = true;
    },
  };
  const search = (query: string, kind?: "typed" | "said" | "run") =>
    find(db, { query, kind }, { where: "1", values: [], timed: false }, ctx).map(
      (section) => section.rows,
    );
  return { search, ctx, file: historyFile(record) };
}

test("questions rank partial matches, stem words, and show the matching part of an answer", async (t) => {
  const pad = "pottery ".repeat(230);
  const { search } = await setup(t, [
    "Kiln",
    [
      said(pad + "released the clay? " + pad),
      "Yes, do that",
      said("release"),
      said("releases"),
      said("how do we"),
      said("clay clay clay release"),
      pad + "releases " + pad,
    ],
  ]);
  const [typed, statements] = search("how do we release the clay?");
  assert.deepEqual(
    typed!.map((x) => x.row.id),
    ["claude-u2", "claude-u7"],
  );
  assert.match(typed![0]!.body, /Answering 00:01: \[…\].*released.*\[…\]\nYes, do that/);
  assert.match(typed![1]!.body, /Answering 00:06: clay clay clay release\n\[…\].*releases.*\[…\]$/);
  assert.match(typed![1]!.render(300), /releases/);
  assert.equal(statements!.length, 4);
  assert.match(statements![0]!.body, /clay clay clay release/);
  assert.equal(search("released", "said")[0]!.length, 4);
  assert.match(search("how do we", "said")[0]![0]!.body, /how do we/);
});

test("independent limits, newest duplicate, marks and whole titles", async (t) => {
  const many = Array.from({ length: 18 }, (_, i) => "glaze " + i);
  const { search, ctx } = await setup(
    t,
    ["Crème wheel", many],
    [
      "River",
      [
        "glaze",
        "glaze",
        "glaze",
        ...many.map(said),
        ...many.map(run),
        run("grovememory session past_find glaze"),
      ],
    ],
  );
  ctx.marks.set("claude-u19", ["marked"]);
  const [typed, statements, runs] = search("glaze");
  assert.deepEqual([typed!.length, statements!.length, runs!.length], [7, 9, 6]);
  assert.deepEqual(
    typed!.slice(-2).map((x) => x.row.id),
    ["claude-u19", "claude-u21"],
  );
  assert.deepEqual(
    search("glaze", "run").map((rows) => rows.length),
    [16],
  );
  assert.equal(
    search("glaze", "run")[0]!.some((x) => x.body.includes("grovememory")),
    false,
  );
  const [named] = search("around CRÈME wheel, then River?");
  assert.equal(named!.length, 12);
  assert.equal(named!.at(-1)!.row.id, "claude-u21");
  assert.equal(search("crème wheels rivers").length, 3);
  assert.equal(search("crème wheel", "said").length, 1);
});

test("follow-up stops at the first typed message and at 30 entries", async (t) => {
  const gap = Array.from({ length: 29 }, (_, i) => said("dry " + i));
  const { search, ctx } = await setup(t, [
    "Kiln",
    [said("outside"), said("inside"), ...gap, "permission", "later"],
  ]);
  ctx.marks.set("claude-u32", ["mark"]);
  assert.match(
    search("inside", "said")[0]![0]!.body,
    /Next typed #\d+ 00:32\n {2}mark\npermission/,
  );
  assert.equal(search("outside", "said")[0]![0]!.body, "outside");
  ctx.hidden.add("claude-u32");
  assert.equal(search("inside", "said")[0]![0]!.body, "inside");
  assert.equal(ctx.omitted, true);
});

test("the newest identical passage represents even a higher-ranked match", async (t) => {
  const shared = "biscuit " + "clay ".repeat(220);
  const { search } = await setup(t, [
    "Kiln",
    [said(shared + "biscuit"), said(shared + "pottery ".repeat(140))],
  ]);
  const [rows] = search("biscuit", "said");
  assert.deepEqual(
    rows!.map((hit) => hit.row.id),
    ["claude-said-u2-0"],
  );
});

test("a full list bounds further passage reads for common matches", async (t) => {
  const { search, ctx } = await setup(t, [
    "Kiln",
    Array.from({ length: 100 }, (_, i) => said("glaze " + i + " " + "clay ".repeat(210 + i))),
  ]);
  const reads = t.mock.method(ctx.hidden, "has");
  const rows = search("how do we release the glaze", "said")[0]!;
  assert.equal(rows.length, 16);
  assert.ok(reads.mock.callCount() <= 32);
});

test("visible BM25 order matches a history with the omitted document absent", async (t) => {
  const messages = [
    said("release"),
    said("releases some clay"),
    said("glaze ".repeat(180) + "released"),
    said("clay clay"),
    said("clay glaze"),
    said("हिन्दी"),
    said("ह न द"),
  ];
  const full = await setup(t, ["wheel", [...messages, "release ".repeat(280)]]);
  const visible = await setup(t, ["wheel", messages]);
  full.ctx.hidden.add("claude-u8");
  for (const query of ["release clay", "glaze releases released", "हिन्दी"]) {
    const ids = ({ search }: typeof full) => search(query, "said")[0]!.map((x) => x.row.id);
    assert.deepEqual(ids(full), ids(visible));
  }
});

test("visible ranks use vocabulary counts without FTS5 size records", async (t) => {
  const messages = [said("glaze"), said("glaze ".repeat(4)), said("glaze on clay"), said("...")];
  const full = await setup(t, ["wheel", [...messages, "glaze ".repeat(400)]]);
  const visible = await setup(t, ["wheel", messages]);
  full.ctx.hidden.add("claude-u5");
  using writer = new DatabaseSync(full.file);
  writer.exec(`DROP TABLE words;
    CREATE VIRTUAL TABLE words USING fts5(name,body,result,answering,
      tokenize='porter unicode61',content='items',content_rowid='n',columnsize=0);
    INSERT INTO words(words) VALUES('rebuild')`);
  const ids = ({ search }: typeof full) => search("glaze clay", "said")[0]!.map((x) => x.row.id);
  assert.deepEqual(ids(full), ids(visible));
});

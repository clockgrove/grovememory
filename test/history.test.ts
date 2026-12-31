import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { switches } from "../src/connect.ts";
import { scanHistory, historyFolder, historyFile } from "../src/history-store.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { ServerError, Sync } from "../src/sync.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const time = (n: number) => new Date(Date.UTC(2020, 0, n)).toISOString();
const user = (n: number, content: unknown, sessionId = "kiln") => ({
  uuid: "u" + n,
  timestamp: time(n),
  type: "user",
  sessionId,
  origin: { kind: "human" },
  message: { content },
});
const agent = (n: number, ...content: unknown[]) => ({ ...user(n, content), type: "assistant" });
const text = (text: string) => ({ type: "text", text });
const run = (command: string) => ({
  type: "tool_use",
  id: "oven",
  name: "Bash",
  input: { command },
});
const result = (content: string) => ({ type: "tool_result", tool_use_id: "oven", content });
const lines = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row) + "\n").join("");

async function setup(t: TestContext) {
  const h = await home(t);
  const record = h.env.GROVEMEMORY_DIR;
  const folder = historyFolder(record);
  const path = historyFile(record);
  await mkdir(h.settings, { recursive: true });
  const project = join(h.logs, "pots");
  await mkdir(project);
  const file = join(project, "kiln.jsonl");
  const scan = () =>
    scanHistory({
      roots: [h.logs],
      settings: h.settings,
      record,
      projects: { kiln: "pots", wheel: "cups", clay: "bowls" },
    });
  const query = (sql: string) => {
    using db = new DatabaseSync(path, { readOnly: true });
    return db
      .prepare(sql)
      .all()
      .map((row) => Object.values(row));
  };
  const bodies = () => query("SELECT body FROM entries ORDER BY at").flat();
  async function absent(...words: string[]) {
    const files = await readdir(folder);
    // The store, and the empty file that says whose turn it is to write.
    assert.deepEqual(files, ["history.gate", "history.sqlite"]);
    for (const file of files) {
      const bytes = await readFile(join(folder, file));
      for (const word of words) assert.ok(!bytes.includes(word), word);
    }
  }
  return { ...h, record, folder, path, file, project, scan, query, bodies, absent };
}

test("an entry written again with the same texts leaves the word index as it is", async (t) => {
  const h = await setup(t);
  await writeFile(h.file, lines(agent(1, text("Fire at noon?")), user(2, "yes")));
  await h.scan();
  using db = new DatabaseSync(h.path);
  const index = () => db.prepare("SELECT id,hex(block) FROM words_data ORDER BY id").all();
  const before = index();
  db.exec("UPDATE items SET at=at, body=body, answering=answering");
  assert.deepEqual(index(), before);
  db.exec("UPDATE items SET answering='At dusk' WHERE kind='typed'");
  const found = db.prepare("SELECT count(*) n FROM words WHERE words MATCH ?");
  assert.equal(found.get("dusk")!.n, 1);
  assert.equal(found.get("answering:noon")!.n, 0);
});

test("history indexes old entries and helpers once and skips unchanged files", async (t) => {
  const h = await setup(t);
  const helper = join(h.project, "kiln/subagents");
  await mkdir(helper, { recursive: true });
  await writeFile(
    join(helper, "agent-a.jsonl"),
    lines({ ...agent(3, text("glaze")), isSidechain: true }),
  );
  const started = join(helper, "workflows/wf_1");
  await mkdir(started, { recursive: true });
  await writeFile(
    join(started, "agent-b.jsonl"),
    lines({ ...agent(4, text("kiln cools")), isSidechain: true }),
  );
  await writeFile(join(started, "journal.jsonl"), "{}\n");
  await writeFile(h.file, lines(user(1, "fire"), agent(2, text("ceramic")), user(1, "fire")));
  assert.equal(await h.scan(), 3);
  assert.deepEqual(h.bodies(), ["fire", "ceramic", "glaze", "kiln cools"]);
  assert.deepEqual(h.query("SELECT helper FROM entries WHERE body='kiln cools'"), [["b"]]);
  assert.deepEqual(h.query("SELECT body FROM words WHERE words MATCH 'ceramic'"), [["ceramic"]]);
  assert.deepEqual(h.query("SELECT helper FROM entries WHERE body LIKE '%laz%'"), [["a"]]);
  const old = await stat(h.path, { bigint: true });
  assert.equal(await h.scan(), 0);
  assert.equal((await stat(h.path, { bigint: true })).mtimeNs, old.mtimeNs);
});

test("history keeps phone prompts typed even after a script joins the session", async (t) => {
  const h = await setup(t);
  await writeFile(
    h.file,
    lines(
      { ...user(1, "shape"), promptSource: "sdk" },
      { ...user(2, "load"), origin: undefined, promptSource: "sdk" },
      { ...user(3, "glaze"), promptSource: "sdk" },
    ),
  );
  await h.scan();
  assert.deepEqual(h.query("SELECT kind,body FROM entries ORDER BY at"), [
    ["typed", "shape"],
    ["message", "load"],
    ["typed", "glaze"],
  ]);
});

test("history survives interrupted input, growth, truncation and deletion", async (t) => {
  const h = await setup(t);
  const tail = lines(user(3, [result("done")]));
  await writeFile(h.file, lines(user(1, "turn"), agent(2, run("mix"))) + tail.slice(0, 20));
  await h.scan();
  assert.deepEqual(h.query("SELECT result FROM entries WHERE kind='run'"), [[null]]);
  await appendFile(h.file, tail.slice(20));
  await h.scan();
  assert.deepEqual(h.query("SELECT result FROM entries WHERE kind='run'"), [["done"]]);
  await writeFile(h.file, lines(user(1, "turn"), user(4, "shape")));
  await h.scan();
  await rm(h.file);
  assert.equal(await h.scan(), 0);
  await writeFile(join(h.project, "other.jsonl"), lines(user(4, "shape")));
  await h.scan();
  assert.deepEqual(h.bodies(), ["turn", "command\nmix", "shape"]);
});

test("history switches cover statements, results, helpers and prompts", async (t) => {
  const h = await setup(t);
  const local = await switches(h.settings);
  await local.apply([{ id: "kiln", revision: "a", on: false }], Date.parse(time(2)));
  await local.apply([{ id: "kiln", revision: "b", on: true }], Date.parse(time(5)));
  await writeFile(
    h.file,
    lines(
      agent(1, run("mix")),
      agent(2, text("hidden")),
      user(3, [result("hidden")]),
      user(4, "hidden"),
      user(5, "back"),
    ),
  );
  const helpers = join(h.project, "kiln/subagents");
  await mkdir(helpers, { recursive: true });
  await writeFile(join(helpers, "agent-b.jsonl"), lines(agent(3, text("hidden"))));
  await h.scan();
  assert.deepEqual(h.bodies(), ["command\nmix", "back"]);
  await h.absent("hidden");
});

test("history discards late results of calls made while switched off", async (t) => {
  const h = await setup(t);
  const local = await switches(h.settings);
  await local.apply([{ id: "kiln", revision: "a", on: false }], Date.parse(time(2)));
  await local.apply([{ id: "kiln", revision: "b", on: true }], Date.parse(time(5)));
  await writeFile(h.file, lines(agent(3, run("hidden")), user(6, [result("late-output")])));
  await h.scan();
  await h.absent("hidden", "late-output");

  // Another log can supply the call after its result has been checkpointed.
  await appendFile(h.file, lines(user(7, [{ ...result("early-output"), tool_use_id: "wheel" }])));
  await h.scan();
  assert.deepEqual(h.query("SELECT result FROM pending"), [["early-output"]]);
  await writeFile(
    join(h.project, "earlier.jsonl"),
    lines(agent(4, { ...run("hidden"), id: "wheel" })),
  );
  await h.scan();
  assert.deepEqual(h.query("SELECT id FROM removed ORDER BY id"), [
    ["claude-run-oven"],
    ["claude-run-wheel"],
  ]);
  assert.equal(await h.scan(), 0);
  await h.absent("hidden", "late-output", "early-output");
});

test("history redacts labelled tool arguments", async (t) => {
  const h = await setup(t);
  const input = {
    password: "tulipgarden9",
    nested: [{ token: "rosebud42", api_key: "sunflower7", note: "visible" }],
  };
  await writeFile(h.file, lines(agent(1, { ...run(""), input })));
  await h.scan();
  await h.absent("tulipgarden9", "rosebud42", "sunflower7");
  assert.match(String(h.bodies()[0]), /visible/);
});

test("history matches results across checkpoints", async (t) => {
  const h = await setup(t);
  await writeFile(h.file, lines(user(3, [result("ochre petal@example.org violet")])));
  await h.scan();
  await h.absent("petal");
  await writeFile(join(h.settings, "remove.txt"), "violet\n");
  h.cli(["redact-again", h.project]);
  await h.absent("violet");
  await writeFile(join(h.project, "earlier.jsonl"), lines(agent(2, run("mix"))));
  assert.equal(await h.scan(), 1);
  assert.deepEqual(
    h.query(
      "SELECT durationMs,failed FROM words JOIN entries ON entries.rowid=words.rowid WHERE words MATCH 'ochre'",
    ),
    [[86400000, 0]],
  );
  assert.equal(await h.scan(), 0);
  await appendFile(h.file, lines(user(4, [{ ...result("cobalt"), tool_use_id: "unmatched" }])));
  await h.scan();
  h.cli(["erase", "--history", "session", "kiln"]);
  await appendFile(h.file, lines(agent(1, run("mix"))));
  await h.scan();
  await h.absent("ochre", "cobalt");
});

test("history uses configured midnight", async (t) => {
  const h = await setup(t);
  Object.assign(h.env, { GROVEMEMORY_TIME_ZONE: "America/Los_Angeles" });
  const rows = lines(
    { ...user(1, "early"), timestamp: "2020-07-02T06:59:59.999Z" },
    { ...user(2, "boundary"), timestamp: "2020-07-02T07:00:00.000Z" },
  );
  await writeFile(h.file, rows);
  await h.scan();
  h.cli(["erase", "--history", "before", "2020-07-02"]);
  await appendFile(h.file, rows);
  await h.scan();
  assert.deepEqual(h.bodies(), ["boundary"]);
  await h.absent("early");
});

test("history checks complete values before cuts and redacts again on disk", async (t) => {
  const h = await setup(t);
  const list = join(h.settings, "remove.txt");
  await writeFile(list, "jasper\n");
  const terms = "jasper petal@example.org marigold";
  const long =
    terms.padEnd(695, " ") +
    "dahlia@example.org" +
    " ".repeat(1200) +
    "tulip@example.org" +
    terms.padStart(395, " ");
  await writeFile(
    h.file,
    lines(
      user(1, terms),
      agent(2, text(terms), { ...run(terms), input: { command: terms, nested: [terms] } }),
      user(3, [result(long)]),
    ),
  );
  await h.scan();
  await h.absent("jasper", "petal", "dahlia", "tulip", "example.org");
  assert.equal(h.query("SELECT body FROM words WHERE words MATCH 'marigold'").length, 3);
  assert.match(
    String(h.query("SELECT result FROM entries WHERE kind='run'")[0]),
    /marigold.*\n\[cut from \d+ characters\]\n.*marigold/,
  );
  await appendFile(list, "marigold\n");
  h.cli(["redact-again", h.project]);
  await h.absent("marigold");
  assert.deepEqual(h.query("SELECT body FROM words WHERE words MATCH 'marigold'"), []);
});

test("history follows CLI and server erasures through replay", async (t) => {
  const h = await setup(t);
  const record = new MemoryRecord(new LocalFolder(h.record), testRedactor());
  for (const [i, value] of ["saffron", "nutmeg"].entries()) {
    await record.add({
      kind: "message",
      session: "kiln",
      id: "claude-u" + (i + 1),
      saidAt: time(i + 1),
      text: value,
    });
    await appendFile(h.file, lines(user(i + 1, value)));
  }
  await h.scan();
  h.cli(["erase", "claude-u1"]);
  await h.absent("saffron");
  assert.deepEqual(h.bodies(), ["nutmeg"]);
  const headers = new Headers({ "GroveMemory-Record": (await record.syncId(true))! });
  await new Sync().run({
    settings: h.settings,
    history: h.record,
    record,
    now: new Date(),
    receive: true,
    all: true,
    stop: new AbortController().signal,
    isAsked: () => false,
    note: async () => {},
    fail: async () => assert.fail(),
    ask: async (path) => {
      if (path === "/v1/files") return Response.json({});
      if (path === "/v1/items") return Response.json([]);
      if (path === "/v1/items/claude-u2") throw new ServerError({ status: 410, headers });
      return new Response();
    },
  });
  await h.absent("nutmeg", "saffron");
  await appendFile(h.file, lines(user(3, "more")));
  await h.scan();
  assert.deepEqual(h.bodies(), ["more"]);
});

test("history removal scopes survive replay and exclusion covers new entries", async (t) => {
  const h = await setup(t);
  await writeFile(
    h.file,
    lines(user(1, "moss"), user(2, "elm", "wheel"), user(3, "cedar", "clay"), user(4, "pine")),
  );
  await h.scan();
  const erase = (...args: string[]) => h.cli(["erase", "--history", ...args]);
  erase("before", "2020-01-02");
  assert.deepEqual(h.bodies(), ["elm", "cedar", "pine"]);
  erase("session", "wheel");
  erase("project", "bowls");
  assert.deepEqual(h.bodies(), ["pine"]);
  erase("exclude", "pots");
  await appendFile(h.file, lines(user(5, "birch"), user(6, "ash", "other")));
  await h.scan();
  await h.absent("moss", "elm", "cedar", "pine", "birch");
  assert.deepEqual(h.bodies(), ["ash"]);
});

test("uninstall lists retained history or deletes it with the record", async (t) => {
  const h = await setup(t);
  await writeFile(h.file, lines(user(1, "stir")));
  await h.scan();
  assert.ok(h.cli(["uninstall"]).includes("Session history"));
  assert.deepEqual(h.bodies(), ["stir"]);
  h.cli(["uninstall", "--delete-record"]);
  await assert.rejects(stat(h.folder), { code: "ENOENT" });
});

test("history is owner-only, readable without WAL and independent of record, models and usage", async (t) => {
  const h = await setup(t);
  await writeFile(h.file, lines(agent(1, text("cobalt"), run("fire")), user(2, [result("ochre")])));
  await h.scan();
  assert.deepEqual(h.query("PRAGMA journal_mode"), [["delete"]]);
  assert.deepEqual(h.query("SELECT result FROM entries WHERE kind='run'"), [["ochre"]]);
  for (const file of [h.folder, h.path]) assert.equal((await stat(file)).mode & 0o077, 0);
  for (const folder of [h.record, h.env.GROVEMEMORY_USAGE_DIR])
    await assert.rejects(stat(folder), { code: "ENOENT" });
});

test("a stopped history batch replays once in the service process", async (t) => {
  const h = await setup(t);
  const rows = Array.from({ length: 150 }, (_, n) => user(n + 1, "tile " + n));
  await writeFile(h.file, lines(...rows.slice(0, 128)));
  await writeFile(join(h.project, "later.jsonl"), lines(...rows.slice(128)));
  const scan = { record: h.record, settings: h.settings, roots: [h.logs] };
  const stop = new AbortController();
  const { HistoryFill } = await import("../src/history-store.ts");
  const fill = new HistoryFill({ ...scan, readers: 1, order: "path" }, () => {
    if (h.bodies().length) stop.abort();
  });
  try {
    await assert.rejects(fill.pass(stop.signal), { name: "AbortError" });
    assert.equal(h.bodies().length, 128);
  } finally {
    await fill.close();
  }
  const child = fork("src/history-worker.ts", [], { execArgv: [] });
  t.after(() => {
    child.kill();
  });
  const status = once(child, "message");
  child.send(scan);
  assert.equal((await status)[0], "done");
  const closed = once(child, "exit");
  child.disconnect();
  assert.deepEqual(await closed, [0, null]);
  assert.deepEqual(
    h.bodies(),
    rows.map((row) => row.message.content),
  );
  assert.equal(await h.scan(), 0);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { hash } from "../src/history-info.ts";
import { scanHistory, historyFile } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import type { PastName } from "../src/past-tools.ts";

function fixture(t: TestContext) {
  const settings = mkdtempSync(join(tmpdir(), "garden-"));
  t.after(() => rmSync(settings, { recursive: true, force: true }));
  const root = join(settings, "opencode");
  mkdirSync(root);
  const old = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = settings;
  t.after(() => {
    if (old === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = old;
  });
  const path = join(root, "opencode.db");
  const record = join(settings, "record");
  const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings };
  const problems: string[] = [];
  const scan = (decisionsSince: string | false = false, extra: string[] = []) =>
    scanHistory({
      settings,
      record,
      roots: [root, ...extra],
      readers: 1,
      decisionsSince,
      report: (problem) => problems.push(problem),
    });
  const call = async (name: PastName, args: object = {}) => {
    const answer = await past(name, { harness: "opencode", ...args }, env, "bud");
    const result = answer.content[0]!.text;
    assert.equal(answer.isError, false, result);
    return result;
  };
  return { path, root, record, env, problems, scan, call };
}
const schema = `
CREATE TABLE session(id TEXT PRIMARY KEY,parent_id TEXT,directory TEXT,title TEXT,version TEXT,time_created INTEGER,time_updated INTEGER);
CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,data TEXT);
CREATE TABLE session_message(id TEXT PRIMARY KEY);`;
const at = (n: number) => Date.UTC(2031, 3, 1, 0, 0, n);
test("OpenCode history attributes messages, commands and results across helpers and forks", async (t) => {
  const { path, record, env, problems, scan, call } = fixture(t);
  using db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL;" + schema);
  function session(id: string, title: string, time: number, parent: string | null = null) {
    db.prepare("INSERT INTO session VALUES(?,?,'/garden/orchard',?,'1.19.6',?,?)").run(
      id,
      parent,
      title,
      at(time),
      at(time),
    );
  }
  function part(session: string, n: number, role: string, data: object) {
    const id = session + n;
    db.prepare("INSERT INTO message VALUES(?,?,?,?,?)").run(
      "msg_" + id,
      session,
      at(n),
      at(n),
      JSON.stringify({ role }),
    );
    db.prepare("INSERT INTO part VALUES(?,?,?,?,?,?)").run(
      "prt_" + id,
      "msg_" + id,
      session,
      at(n),
      at(n),
      JSON.stringify(data),
    );
  }
  const text = (text: string) => ({ type: "text", text });
  session("bud", "Winter crops", 0);
  session("bee", "Pollination", 5, "bud");
  session("twig", "Winter crops (fork #1)", 8);
  session("leaf", "Renamed branch", 10);
  for (const id of ["bud", "twig", "leaf"]) {
    part(id, 1, "user", text("choose seedlings"));
    part(id, 2, "assistant", text("Check the soil"));
  }
  part("bud", 3, "user", { ...text("injected prompt"), synthetic: true });
  part("bud", 4, "user", { ...text("shell wrapper"), synthetic: true });
  const tool = {
    type: "tool",
    tool: "bash",
    callID: "delta",
    state: { input: { command: "echo marigold" }, status: "running" },
  };
  part("bud", 5, "assistant", tool);
  part("bee", 6, "user", text("helper assignment"));
  part("bee", 7, "assistant", text("bees arrived"));
  part("twig", 9, "user", text("plant bulbs"));
  part("leaf", 9, "user", text("plant bulbs"));
  part("leaf", 12, "user", text("plant trees"));
  const unchanged = () => [readFileSync(path), readFileSync(path + "-wal")];
  const before = unchanged();
  await scan();
  assert.deepEqual(problems, []);
  assert.deepEqual(unchanged(), before);
  assert.equal(await scan(), 0);
  db.prepare("UPDATE part SET data=?,time_updated=? WHERE id='prt_bud5'").run(
    JSON.stringify({
      ...tool,
      state: { ...tool.state, status: "completed", output: "orange petals" },
    }),
    at(13),
  );
  part("bud", 11, "assistant", text("Finished planting"));
  await scan();
  assert.equal((await call("past_typed")).match(/choose seedlings/g)?.length, 1);
  // Decisions for other agents must never hide search-only prompts.
  await scan("");
  const typed = await call("past_typed");
  assert.match(typed, /opencode "Winter crops"/);
  assert.match(typed, /plant bulbs/);
  assert.match(typed, /plant trees/);
  assert.equal(typed.match(/choose seedlings/g)?.length, 1);
  assert.doesNotMatch(typed, /injected|wrapper|assignment|marigold|bees/);
  const found = await call("past_find", { query: "seedlings", project: "orchard" });
  assert.match(found, /opencode "Winter crops"/);
  const grep = await call("past_grep", { pattern: "orange petals", kind: "run" });
  assert.match(grep, /opencode "Winter crops".*run/);
  const read = await call("past_read", { entry: Number(/#(\d+)/.exec(grep)![1]) });
  assert.match(read, /opencode "Winter crops"/);
  assert.match(read, /echo marigold/);
  assert.match(read, /orange petals/);
  assert.match(read, /Finished planting/);
  assert.match(await call("past_grep", { pattern: "bees arrived" }), /helper bee/);
  assert.doesNotMatch(await call("past_typed", { harness: "codex" }), /seedlings/);
  using history = new DatabaseSync(historyFile(record), { readOnly: true });
  assert.equal(
    history.prepare("SELECT parent FROM helpers WHERE child=?").get("s" + hash("bee"))?.parent,
    "s" + hash("bud"),
  );
  assert.equal(
    history.prepare("SELECT value FROM meta WHERE name=?").get("copy/s" + hash("twig"))?.value,
    "s" + hash("bud"),
  );
  assert.equal(
    history.prepare("SELECT count(*) n FROM entries WHERE body='Check the soil'").get()?.n,
    1,
  );
  assert.equal(
    history.prepare("SELECT value FROM meta WHERE name=?").get("copy/s" + hash("leaf"))?.value,
    "s" + hash("twig"),
  );
  const shell = (name: string) =>
    spawnSync(process.execPath, ["src/session.ts", name, "--harness", "opencode"], {
      env: { ...env, OPENCODE: "1", AGENT: "1" },
      encoding: "utf8",
    });
  assert.match(shell("past_typed").stdout, /choose seedlings/);
  assert.match(shell("what_holds").stderr, /search only/);
});

test("OpenCode reports unavailable and unknown databases and leaves a closed WAL alone", async (t) => {
  const { path, root, scan, problems } = fixture(t);
  await scan();
  assert.deepEqual(readdirSync(root), []);
  {
    using db = new DatabaseSync(path);
    db.exec(schema + "BEGIN EXCLUSIVE");
    await scan();
    db.exec("ROLLBACK; PRAGMA journal_mode=WAL; INSERT INTO session_message VALUES('future')");
    await scan();
    db.exec("DELETE FROM session_message");
  }
  assert.deepEqual(problems, [
    "OpenCode database is missing.",
    "OpenCode database is busy.",
    "OpenCode database is unreadable or has an unknown format.",
  ]);
  const before = readFileSync(path);
  await scan();
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(readdirSync(root), ["opencode.db"]);
  assert.equal(problems.length, 3);
});

test("OpenCode reports invalid results while other logs advance and retries after repair", async (t) => {
  const { path, root, scan, problems, call } = fixture(t);
  const logs = join(root, "garden");
  mkdirSync(logs);
  writeFileSync(
    join(logs, "gate.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "seed",
      origin: { kind: "human" },
      sessionId: "gate",
      timestamp: "2021-02-03T09:00:00.000Z",
      message: { role: "user", content: "Count robins" },
    }) + "\n",
  );
  using db = new DatabaseSync(path);
  db.exec(
    schema +
      `
    INSERT INTO session VALUES('bud',NULL,'/garden','Plants','1.19.6',1,1);
    INSERT INTO message VALUES('m','bud',1,1,'{"role":"assistant"}');
    INSERT INTO part VALUES('p','m','bud',1,1,'{"type":"tool","tool":"bash","state":{"status":"completed","output":{}}}');
  `,
  );
  for (let i = 0; i < 2; i++) await scan(false, [join(root, "*")]);
  assert.deepEqual(
    problems,
    Array(2).fill("OpenCode database is unreadable or has an unknown format."),
  );
  assert.match(await call("past_typed", { harness: "claude-code" }), /Count robins/);
  db.exec("UPDATE part SET data=json_set(data,'$.state.output','marigold')");
  await scan();
  assert.match(await call("past_grep", { pattern: "marigold" }), /marigold/);
});

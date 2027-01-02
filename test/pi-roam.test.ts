import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { connect } from "../src/connect.ts";
import { HistoryFill, historyFile } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { pastInputs, type PastName } from "../src/past-tools.ts";
import { piRoot } from "../src/pi-roam.ts";
import { home } from "./helpers/setup.ts";

const owner = "pi.things.store:pi.things.owner";
const workspaces = "pi.things.store:pi.things.workspaces";
const agents = "pi.sessions.store:pi.sessions.agents";
const conversations = "pi.sessions.store:pi.sessions.conversations";
const entries = "pi.harness.durable:entries";
const start = Date.UTC(2031, 3, 1);

async function stores(t: TestContext, pis?: string) {
  const settings = await mkdtemp(join(tmpdir(), "roam-"));
  const record = join(settings, "record");
  const root = pis ?? join(settings, "pis");
  const env = {
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: record,
    GROVEMEMORY_TIME_ZONE: "UTC",
  };
  let warnings = 0;
  const fill = new HistoryFill({
    settings,
    record,
    piRoot: root,
    roots: [],
    readers: 1,
    decisionsSince: "",
    onUnavailable() {
      warnings++;
    },
  });
  const opened: DatabaseSync[] = [];
  t.after(async () => {
    await fill.close();
    for (const db of opened) db.close();
    await rm(settings, { recursive: true, force: true });
  });
  async function create(folder: string, tables: string[]) {
    await mkdir(folder, { recursive: true });
    const db = new DatabaseSync(join(folder, "store.sqlite"));
    opened.push(db);
    db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE chord_store_schema(singleton INTEGER PRIMARY KEY,version INTEGER);
 INSERT INTO chord_store_schema VALUES (1,4);
 CREATE TABLE chord_tables(name TEXT PRIMARY KEY,definition TEXT);`);
    for (const name of tables)
      db.prepare("INSERT INTO chord_tables VALUES(?,?)").run(
        name,
        JSON.stringify({ table: name, version: 1, state: "ready" }),
      );
    return db;
  }
  async function pi(name: string, person = "p1", folder = "/orchard/kiln") {
    const home = join(root, name);
    const server = await create(join(home, "server"), [owner, workspaces, agents, conversations]);
    server.exec(`CREATE TABLE "${owner}"(mark TEXT,person TEXT);
 CREATE TABLE "${workspaces}"(workspace TEXT,kind TEXT,name TEXT);
 INSERT INTO "${workspaces}" VALUES ('bud','pi.sessions.session','Blue glaze');
 CREATE TABLE "${agents}"(agentThing TEXT,session TEXT,main TEXT,location TEXT);
 CREATE TABLE "${conversations}"(agentThing TEXT,conversation TEXT,name TEXT,location TEXT,lastActivityAt INTEGER,subagent INTEGER,forked INTEGER);
 INSERT INTO "${conversations}" VALUES ('twig','1','','null',${start},0,0),('twig','2','Scout','null',${start},1,0),('twig','3','Branch','null',${start},1,1);`);
    server.prepare(`INSERT INTO "${owner}" VALUES('owner',?)`).run(person);
    server
      .prepare(`INSERT INTO "${agents}" VALUES('twig','bud','1',?)`)
      .run(JSON.stringify({ machine: "here", folder }));
    const dir = join(home, "workers/bud");
    const worker = await create(dir, [entries]);
    worker.exec(
      `CREATE TABLE "${entries}"(id INTEGER PRIMARY KEY,conversation_id INTEGER,commit_seq INTEGER,record TEXT)`,
    );
    let id = 0;
    function add(
      message: { role: string; [key: string]: unknown },
      conversationId = 1,
      data?: object,
    ) {
      id++;
      const record = {
        id,
        conversationId,
        kind: data
          ? "pi.harness.input"
          : message.role === "toolResult"
            ? "pi.tool-result"
            : "pi." + message.role,
        data,
        model: [{ timestamp: start + id, ...message }],
      };
      worker
        .prepare(`INSERT INTO "${entries}" VALUES(?,?,?,?)`)
        .run(id, conversationId, id, JSON.stringify(record));
    }
    const send = (text: string, author: object = { kind: "person", name: "Fern", person: "p1" }) =>
      add(
        {
          role: "user",
          content: ['<sender name="Fern"/>', "chat digest", text, "mention expansion"].map(
            (text) => ({ type: "text", text }),
          ),
        },
        1,
        { author, chat: { messages: 1 }, mentions: [{ blocks: 1 }] },
      );
    return { dir, worker, server, send, add };
  }
  async function call(name: PastName, args: object = {}) {
    const input = { harness: "pi-roam", ...args };
    pastInputs[name].parse(input);
    const result = await past(name, input, env);
    const text = result.content[0]!.text;
    assert.equal(result.isError, false, text);
    return text;
  }
  return { pi, root, call, fill, file: historyFile(record), warnings: () => warnings };
}

test("Pi Roam searches a live WAL through all four tools and follows new results", async (t) => {
  const { pi, call, fill, warnings } = await stores(t);
  const { add, send, dir, server } = await pi("east");
  send("cobalt bowl");
  add({
    role: "assistant",
    content: [
      { type: "text", text: "porcelain ready" },
      { type: "toolCall", id: "turn", name: "bash", arguments: { command: "weigh clay" } },
    ],
  });
  const files = async () =>
    Promise.all(
      (await readdir(dir))
        .sort()
        .map(async (f) => [
          f,
          (await stat(join(dir, f), { bigint: true })).mtimeNs,
          await readFile(join(dir, f)),
        ]),
    );
  const before = await files();
  await fill.pass();
  assert.equal(warnings(), 0);
  assert.deepEqual(await files(), before);
  assert.match(
    await call("past_find", { query: "porcelain", session: "glaze", project: "kiln" }),
    /pi-roam "Blue glaze" · project "kiln".*said\n> porcelain ready/,
  );
  assert.match(await call("past_typed"), /pi-roam "Blue glaze".*typed\n> cobalt bowl/);
  add({
    role: "toolResult",
    toolCallId: "turn",
    toolName: "bash",
    content: [{ type: "text", text: "five ounces" }],
    isError: false,
  });
  await fill.pass();
  const grep = await call("past_grep", { pattern: "ounces" });
  assert.match(grep, /pi-roam .*run/);
  const entry = Number(grep.match(/#(\d+) .*pi-roam .*run/)?.[1]);
  const read = await call("past_read", { entry });
  assert.match(read, /pi-roam .*run[\s\S]*weigh clay[\s\S]*five ounces/);
  assert.equal(await fill.pass(), 0);
  server.exec(`UPDATE "${workspaces}" SET name='Red clay'`);
  await fill.pass();
  assert.match(await call("past_typed"), /"Red clay"/);
});

test("Pi Roam owner and project are local to each Pi, with named messages, helpers and copies", async (t) => {
  const { pi, file, call, fill } = await stores(t);
  const east = await pi("east");
  east.send("first choice");
  for (const author of [
    { kind: "person", person: "p2" },
    { kind: "agent", session: "fern" },
    { kind: "subagent", conversation: "2", outcome: "answered" },
    { kind: "plugin", plugin: "pi.example" },
  ])
    east.send("posted " + author.kind, { ...author, name: "Ash " + author.kind });
  const west = await pi("west", "p2", join(dirname(piRoot()), "scratch/bud"));
  west.send("elsewhere");
  west.send("second choice", { kind: "person", person: "p2", name: "Reed" });
  for (const key of [2, 3])
    west.add({ role: "assistant", content: [{ type: "text", text: "working " + key }] }, key);
  await fill.pass();
  const typed = await call("past_typed");
  assert.match(typed, /first choice/);
  assert.match(typed, /pi-roam "Blue glaze" · person · typed\n> second choice/);
  assert.doesNotMatch(typed, /posted|elsewhere|sender|digest|expansion/);
  using db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare("SELECT kind,body,project,helper FROM entries ORDER BY body").all();
  assert.equal(rows.length, 9);
  for (const kind of ["person", "agent", "subagent", "plugin"])
    assert.ok(
      rows.some((r) => r.kind === "message" && r.body === "Ash " + kind + ": posted " + kind),
    );
  assert.ok(rows.some((r) => r.body === "Fern: elsewhere" && r.kind === "message"));
  assert.equal(rows.find((r) => r.body === "second choice")?.project, "");
  assert.equal(rows.find((r) => r.body === "first choice")?.project, "kiln");
  assert.equal(rows.find((r) => r.body === "working 2")?.helper, "Scout");
  assert.match(
    await call("past_grep", { pattern: "working 3" }),
    /helper copy of bud-[a-f0-9]{12}-1 · Branch/,
  );
  assert.equal(db.prepare("SELECT count(*) n FROM helpers").get()?.n, 4);
  east.server.exec(`UPDATE "${owner}" SET person='p2'`);
  await fill.pass();
  const changed = await call("past_typed");
  assert.doesNotMatch(changed, /first choice/);
  assert.match(changed, /posted person/);
});

test("Pi Roam reports missing, busy and unsupported stores without creating or changing them", async (t) => {
  const { pi, root, fill, warnings, call } = await stores(t);
  const { worker, server, send, dir } = await pi("east");
  send("eventual search");
  await mkdir(join(root, ".east.secrets-key-a123"));
  await fill.pass();
  assert.equal(warnings(), 0);
  const empty = join(root, "absent");
  await mkdir(empty);
  await fill.pass();
  assert.equal(warnings(), 1);
  assert.deepEqual(await readdir(empty), []);
  await rm(empty, { recursive: true });
  server.exec("UPDATE chord_store_schema SET version=5");
  await fill.pass();
  assert.equal(warnings(), 2);
  server.exec("UPDATE chord_store_schema SET version=4");
  worker.exec(`UPDATE chord_tables SET definition='{"version":2,"state":"ready"}'`);
  send("after repair");
  await fill.pass();
  assert.equal(warnings(), 3);
  assert.doesNotMatch(await call("past_typed"), /after repair/);
  worker.exec(`UPDATE chord_tables SET definition='{"version":1,"state":"ready"}'`);
  const journal = join(dir, "store.sqlite-journal");
  worker.exec(
    "PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE; UPDATE chord_store_schema SET version=5",
  );
  const before = await readFile(journal);
  await fill.pass();
  assert.equal(warnings(), 4);
  assert.deepEqual(await readFile(journal), before);
  assert.doesNotMatch(await call("past_typed"), /after repair/);
  worker.exec("ROLLBACK");
  await fill.pass();
  assert.match(await call("past_typed"), /after repair/);
  assert.equal(warnings(), 4);
});

test("Pi Roam alone fills service history and searches it with decisions on", async (t) => {
  const h = await home(t, false);
  Object.assign(h.env, { TMPDIR: tmpdir() });
  const root = join(
    h.root,
    process.platform === "darwin" ? "Library/Application Support/Pi/pis" : ".local/share/pi/pis",
  );
  const { pi } = await stores(t, root);
  (await pi("default")).send("cobalt bowl");
  h.cli(["setup", "--search-only", "--no-rerank"]);
  const child = spawn(process.execPath, ["src/grovememory.ts", "feed", "--search-only"], {
    env: h.env,
    timeout: 20000,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exit = once(child, "exit");
  try {
    const lines = createInterface({ input: child.stderr });
    const [line] = await Promise.race([once(lines, "line"), exit]);
    assert.equal(line, "First session history scan complete.");
    assert.match(
      h.cli(["session", "past_find", "cobalt"]),
      /pi-roam "Blue glaze".*typed\n> cobalt bowl/,
    );
  } finally {
    child.kill();
    await exit;
  }
  await writeFile(h.config, JSON.stringify({ since: "all" }));
  assert.match(h.cli(["session", "past_find", "cobalt"], 1), /not connected/);
  const instructions = await readFile(join(h.root, ".config/pi/AGENTS.md"), "utf8");
  const command = instructions.match(
    /`GROVEMEMORY_PI_ROAM=1 grovememory (session past_find words)`/,
  );
  assert.ok(command);
  Object.assign(h.env, { GROVEMEMORY_PI_ROAM: "1" });
  assert.match(
    h.cli(command[1]!.replace("words", "cobalt").split(" ")),
    /pi-roam "Blue glaze".*typed\n> cobalt bowl/,
  );
  const refusal = "Pi Roam has search only. Use past_find, past_grep, past_read or past_typed.\n";
  assert.equal(h.cli(["session", "what_holds"], 1), refusal);
  await connect(h.settings, "kiln", true);
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "kiln" });
  assert.equal(h.cli(["session", "what_holds"], 1), refusal);
  Reflect.deleteProperty(h.env, "CLAUDE_CODE_SESSION_ID");
  await writeFile(join(h.settings, "off"), "");
  assert.match(h.cli(["session", "past_find", "cobalt"], 1), /switched GroveMemory off/);
});

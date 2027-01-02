import { createHash } from "node:crypto";
import { watchLogs } from "../src/watch.ts";
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { chmodSync, watch, writeFileSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { discoveryDelay } from "../src/history-worker.ts";
import { deleteHistory } from "../src/erase-history.ts";
import { switches } from "../src/connect.ts";
import {
  forgetHistory,
  forgetIds,
  readersFor,
  HistoryFill,
  historyFile,
  historyFolder,
  historyRunning,
  historyProgress,
  type Scan,
  scanHistory,
} from "../src/history-store.ts";

const at = (n: number) => new Date(Date.UTC(2020, 0, 1, 0, 0, n)).toISOString();
const line = (row: object) => JSON.stringify(row) + "\n";
const row = (session: string, id: string, n: number, type: string, content: unknown) =>
  line({
    uuid: id,
    timestamp: at(n),
    type,
    sessionId: session,
    origin: { kind: "human" },
    message: { content },
  });
const typed = (session: string, id: string, n: number, text: string) =>
  row(session, id, n, "user", text);
const said = (session: string, id: string, n: number, text: string) =>
  row(session, id, n, "assistant", [{ type: "text", text }]);
const call = (session: string, id: string, n: number, command: string) =>
  row(session, "c" + id, n, "assistant", [
    { type: "tool_use", id, name: "Bash", input: { command } },
  ]);
const result = (session: string, id: string, n: number, content: string) =>
  row(session, "r" + id, n, "user", [{ type: "tool_result", tool_use_id: id, content }]);
const title = (session: string, customTitle: string) =>
  line({ type: "custom-title", sessionId: session, customTitle });
const cx = (n: number, type: string, payload: object) => line({ timestamp: at(n), type, payload });
const child = (id: string, parent?: string) =>
  cx(0, "session_meta", {
    id,
    timestamp: at(0),
    source: parent ? { subagent: { thread_spawn: { parent_thread_id: parent } } } : "cli",
  });
const prompt = (n: number, message: string) =>
  cx(n, "event_msg", { type: "user_message", message });

async function home(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "fill-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projects = join(root, "projects");
  const sessions = join(root, "sessions");
  const settings = join(root, "settings");
  await mkdir(settings);
  await mkdir(projects);
  async function write(path: string, body: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    return path;
  }
  const names = Object.fromEntries(Array.from({ length: 400 }, (_, n) => ["s" + n, "p" + (n % 5)]));
  const scan = (record: string, more: Partial<Scan> = {}): Scan => ({
    record: join(root, record),
    settings,
    roots: [projects, sessions],
    projects: names,
    ...more,
  });
  return {
    root,
    projects,
    sessions,
    settings,
    scan,
    claude: (name: string, body: string) => write(join(projects, name + ".jsonl"), body),
    codex: (id: string, body: string) =>
      write(join(sessions, "2020/01/01/rollout-date-" + id + ".jsonl"), body),
  };
}

/** Everything a store holds that a reader or a later pass can see, in a fixed order. */
function dump(record: string) {
  using db = new DatabaseSync(historyFile(record));
  const all = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((found) => ({ ...found }));
  assert.deepEqual(all("PRAGMA integrity_check"), [{ integrity_check: "ok" }]);
  // The word index has every word of every entry, and no word of anything else.
  db.exec("INSERT INTO words(words,rank) VALUES('integrity-check',1)");
  const columns = all("PRAGMA table_xinfo(entries)")
    .map((column) => String(column.name))
    .filter((name) => name !== "rowid");
  const entries = all(`SELECT ${columns.join(",")} FROM entries ORDER BY id`);
  assert.equal(new Set(entries.map((entry) => entry.id)).size, entries.length, "each entry once");
  return {
    entries,
    words: all(
      "SELECT id FROM words JOIN entries ON entries.rowid=words.rowid WHERE words MATCH 'word' ORDER BY id",
    ),
    pending: all(
      "SELECT id,at,sessionKey,projectKey,result,failed,answered FROM pending ORDER BY id",
    ),
    helpers: all("SELECT * FROM helpers ORDER BY child"),
    removed: all("SELECT * FROM removed ORDER BY id"),
    sessions: all("SELECT harness,key,session,title FROM sessions ORDER BY harness,key"),
  };
}
type Dump = ReturnType<typeof dump>;
/**
 * Whether two stores hold the same. It names the first few differences and never hands two large
 * values to an assertion: printing how they differ took 38 GB once.
 */
function same(actual: Dump, expected: Dump, label: string) {
  const differences: string[] = [];
  let count = 0;
  function report(difference: string) {
    count++;
    if (differences.length < 8) differences.push(difference);
  }
  for (const part of Object.keys(expected) as (keyof Dump)[]) {
    const key = (row: Record<string, unknown>) =>
      String(row.id ?? row.child ?? String(row.harness) + "/" + row.key);
    const want = new Map(expected[part].map((row) => [key(row), row]));
    const have = new Map(actual[part].map((row) => [key(row), row]));
    for (const [id, row] of want) {
      const other = have.get(id);
      if (!other) report(`${part} ${id}: missing`);
      else
        for (const field of Object.keys(row))
          if (row[field] !== other[field]) report(`${part} ${id}: ${field} differs`);
    }
    for (const id of have.keys()) if (!want.has(id)) report(`${part} ${id}: extra`);
    if (expected[part].length !== actual[part].length)
      report(`${part}: ${actual[part].length} for ${expected[part].length}`);
  }
  assert.equal(count, 0, `${label}: ${count} differences, first ${differences.join("; ")}`);
}
const bodies = (record: string) => dump(record).entries.map((entry) => entry.body);
async function absent(record: string, ...words: string[]) {
  const folder = historyFolder(record);
  for (const file of await readdir(folder)) {
    const bytes = await readFile(join(folder, file));
    for (const word of words) assert.ok(!bytes.includes(word), word + " in " + file);
  }
}

/** Logs with all that makes the order matter. */
async function tangle(h: Awaited<ReturnType<typeof home>>) {
  // A session, and a fork that begins with a copy of it under the fork's own name.
  const first =
    typed("s1", "a1", 1, "word one") +
    said("s1", "a2", 2, "word two") +
    call("s1", "t1", 3, "word three") +
    result("s1", "t1", 5, "word four");
  await h.claude("m/s1", first);
  await h.claude("moved/s1", first + typed("s1", "resumed", 7, "word resumed"));
  const forked = JSON.parse(typed("fork", "a1", 1, "word one"));
  await h.claude(
    "fork/copy",
    line({ ...forked, forkedFrom: { sessionId: "s1" } }) +
      typed("fork", "branch", 8, "word branch"),
  );
  await h.claude("b/s2", first.replaceAll('"s1"', '"s2"') + typed("s2", "a5", 6, "word five"));
  await h.claude("z/s3", first.replaceAll('"s1"', '"s3"'));
  // A call in one log, its result in a log before it and in one after it, with different words.
  await h.claude("k/s4", typed("s4", "a6", 1, "word six") + call("s4", "t2", 2, "word seven"));
  await h.claude("a/s5", result("s5", "t2", 4, "word early") + typed("s5", "a7", 5, "word eight"));
  await h.claude("y/s6", result("s6", "t2", 9, "word late") + call("s6", "t3", 10, "word open"));
  // A result whose call no log has, and a title in a log before its session's.
  await h.claude("c/s7", result("s7", "t9", 4, "word orphan") + title("s8", "Named early"));
  await h.claude("q/s8", title("s8", "Named") + typed("s8", "a8", 1, "word nine"));
  await h.claude("d/s9", title("s9", "No entries"));
  const message = {
    ...JSON.parse(typed("s1", "a1", 1, "word as message")),
    origin: { kind: "peer" },
  };
  await h.claude("e/copies", line(message) + call("s1", "denied", 5, "word copy"));
  await h.claude("f/excluded", call("nest", "denied", 5, "hidden call"));
  // Four levels of helpers. The session at the top was off for a while; every child's log sorts
  // before its parent's.
  await h.codex("a-bloom", child("bloom", "leaf") + prompt(5, "hidden bloom"));
  await h.codex("a-leaf", child("leaf", "bud") + prompt(1, "word leaf") + prompt(5, "hidden leaf"));
  await h.codex("b-bud", child("bud", "twig") + prompt(2, "word bud") + prompt(6, "hidden bud"));
  await h.codex(
    "c-twig",
    child("twig", "nest") + prompt(4, "hidden twig") + prompt(10, "word twig"),
  );
  await h.codex("d-nest", child("nest") + prompt(7, "hidden nest") + prompt(11, "word nest"));
  const local = await switches(h.settings);
  await local.apply([{ id: "nest", revision: "a", on: false }], Date.parse(at(3)));
  await local.apply([{ id: "nest", revision: "b", on: true }], Date.parse(at(9)));
}

test("fill 1 any order and any number of readers give the same store", async (t) => {
  const h = await home(t);
  await tangle(h);
  await scanHistory(h.scan("serial", { readers: 1, order: "path" }));
  const serial = dump(h.scan("serial").record);
  assert.equal(serial.entries.length, 15);
  assert.equal(serial.helpers.length, 4);
  assert.ok(!JSON.stringify(serial).includes("hidden"));
  await absent(h.scan("serial").record, "hidden");
  const by = Object.fromEntries(serial.entries.map((entry) => [entry.body, entry]));
  assert.equal(by["word one"]?.kind, "typed");
  assert.ok(!by["command\nword copy"]);
  // The copy in the log with the lowest key is the one kept, and so is its result.
  const copies = ["word two", "command\nword three"].map((body) => by[body]!);
  assert.equal(new Set(copies.map((entry) => entry.session)).size, 1);
  assert.equal(copies[1]!.result, "word four");
  const lowest = (paths: string[]) =>
    paths
      .map((path) => ({
        path,
        key: createHash("sha256")
          .update(join(h.projects, path + ".jsonl"))
          .digest("hex"),
      }))
      .sort((a, b) => a.key.localeCompare(b.key))[0]!.path;
  assert.equal(copies[0]!.session, lowest(["m/s1", "moved/s1", "b/s2", "z/s3"]).split("/")[1]);
  assert.equal(
    by["command\nword seven"]!.result,
    lowest(["a/s5", "y/s6"]) === "a/s5" ? "word early" : "word late",
  );
  assert.equal(by["command\nword open"]!.result, null);
  assert.deepEqual(
    serial.pending.map((held) => held.result),
    ["word orphan"],
  );
  assert.deepEqual(
    serial.sessions.filter((session) => session.title).map((session) => session.title),
    // Of two logs that name a session, the one whose last entry is the later one names it.
    ["Named early"],
  );
  for (const [name, more] of Object.entries({
    reverse: { readers: 1, order: "reverse" },
    recent: { readers: 1, order: "recent" },
    three: { readers: 3, order: "recent" },
    many: { readers: 8, order: "reverse" },
  } satisfies Record<string, Partial<Scan>>)) {
    await scanHistory(h.scan(name, more));
    same(dump(h.scan(name).record), serial, name);
  }
  // In two parts, in both orders, each with the logs of the other part still to come.
  for (const [name, firstRoot] of [
    ["helpers-first", h.sessions],
    ["helpers-last", h.projects],
  ] as const) {
    await scanHistory(h.scan(name, { roots: [firstRoot] }));
    await scanHistory(h.scan(name, { readers: 2 }));
    same(dump(h.scan(name).record), serial, name);
    assert.equal(await scanHistory(h.scan(name)), 0);
  }
});

test("watched empty logs use the harness of their first write", async (t) => {
  const h = await home(t);
  const rollout = await h.codex("loom", "");
  const events = join(h.root, "session-state", "nest", "events.jsonl");
  await mkdir(dirname(events), { recursive: true });
  await writeFile(events, "");
  const scan = h.scan("record", { roots: [h.sessions, join(h.root, "session-state")] });
  const fill = new HistoryFill(scan);
  t.after(() => fill.close());
  await fill.pass(undefined, [rollout, events]);
  await appendFile(rollout, child("loom") + prompt(1, "word loom"));
  await appendFile(
    events,
    line({ timestamp: at(0), type: "session.start", id: "c0", data: { sessionId: "nest" } }) +
      line({
        timestamp: at(1),
        type: "user.message",
        id: "c1",
        data: { clientTurnId: "t", content: "word nest" },
      }),
  );
  await fill.pass(undefined, [rollout, events]);
  assert.deepEqual(
    dump(scan.record)
      .entries.map((row) => row.body)
      .sort(),
    ["word loom", "word nest"],
  );
  assert.equal(await fill.pass(), 0);
});

test("idle rollouts retain their title index across full passes", async (t) => {
  const h = await home(t);
  const rollout = await h.codex("loom", child("loom") + prompt(1, "word loom"));
  const scan = h.scan("record", { roots: [dirname(rollout)] });
  const fill = new HistoryFill(scan);
  t.after(() => fill.close());
  const index = join(h.root, "session_index.jsonl");
  await writeFile(index, line({ id: "loom", thread_name: "First" }));
  await fill.pass();
  assert.equal(dump(scan.record).sessions[0]?.title, "First");
  await appendFile(index, line({ id: "loom", thread_name: "Changed" }));
  await fill.pass();
  assert.equal(dump(scan.record).sessions[0]?.title, "Changed");
});

test("fill 2 one reader set serves pass after pass, and a title waits for its session", async (t) => {
  const h = await home(t);
  await h.claude("a/s1", title("s2", "Kept for later") + typed("s1", "a1", 1, "word one"));
  const fill = new HistoryFill(h.scan("record", { readers: 2 }));
  t.after(() => fill.close());
  assert.equal(await fill.pass(), 1);
  assert.equal(await fill.pass(), 0);
  await absent(h.scan("record").record, "Kept for later");
  const other = await h.claude("b/s2", typed("s2", "a2", 2, "word two"));
  assert.equal(await fill.pass(undefined, [other]), 2);
  assert.deepEqual(
    dump(h.scan("record").record)
      .sessions.map((session) => session.title)
      .sort(),
    ["Kept for later", null],
  );
  using db = new DatabaseSync(historyFile(h.scan("record").record), { readOnly: true });
  assert.equal(historyProgress(db)?.left, 0);
});

test("fill 3 a log that grew is read on from where it ended", async (t) => {
  const h = await home(t);
  const filler = "x".repeat(90);
  const log = await h.claude(
    "a/s1",
    typed("s1", "a1", 1, "word first") +
      said("s1", "a2", 2, "said before " + filler) +
      call("s1", "t1", 3, "word running"),
  );
  const fill = new HistoryFill(h.scan("record"));
  t.after(() => fill.close());
  await fill.pass();
  // Words at the start are changed in place: a pass that read them again would store them.
  const file = await open(log, "r+");
  await file.write("word wrong", (await readFile(log, "utf8")).indexOf("word first"));
  await file.close();
  await appendFile(log, result("s1", "t1", 4, "word done") + typed("s1", "a3", 5, "word new"));
  assert.equal(await fill.pass(undefined, [log]), 1);
  const now = dump(h.scan("record").record).entries;
  assert.deepEqual(
    now
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))
      .map((entry) => [entry.body, entry.result, entry.answering]),
    [
      ["word first", null, null],
      ["said before " + filler, null, null],
      ["command\nword running", "word done", null],
      ["word new", null, "said before " + filler],
    ],
  );
  // A log that was written again from its start is read from its start.
  await writeFile(log, typed("s1", "a4", 6, "word again " + filler.repeat(6)));
  await fill.pass();
  assert.ok(bodies(h.scan("record").record).includes("word again " + filler.repeat(6)));
});

/** The service's own process, as the installed service starts it. */
function service(t: TestContext, scan: Scan) {
  const worker = fork("src/history-worker.ts", [], { execArgv: [] });
  t.after(() => void worker.kill("SIGKILL"));
  worker.send(scan);
  return worker;
}
async function done(worker: ChildProcess) {
  assert.equal((await once(worker, "message"))[0], "done");
}
const count = (record: string) => {
  try {
    using db = new DatabaseSync(historyFile(record), { readOnly: true, timeout: 5000 });
    return Number(db.prepare("SELECT count(*) AS n FROM items").get()!.n);
  } catch {
    return 0;
  }
};
async function writing(record: string, kill?: ChildProcess) {
  const folder = historyFolder(record);
  await mkdir(folder, { recursive: true });
  const events = watch(folder);
  try {
    // The first batch after a crash may replay only rows already present. A new
    // progress record, even with the same count, proves the service committed.
    let previous: string | undefined;
    if (kill && count(record)) {
      using db = new DatabaseSync(historyFile(record), { readOnly: true, timeout: 5000 });
      previous = historyProgress(db)?.at;
    }
    for (;;) {
      if (count(record)) {
        using db = new DatabaseSync(historyFile(record), { readOnly: true, timeout: 5000 });
        // Hold a read transaction until the signal so a concurrent commit cannot
        // finish the fill between checking progress and interrupting the service.
        db.exec("BEGIN");
        const progress = historyProgress(db)!;
        if (progress.at !== previous) {
          assert.ok(progress.left > 0 && progress.left <= progress.logs);
          assert.ok(progress.since);
          kill?.kill("SIGKILL");
          return Number(db.prepare("SELECT count(*) AS n FROM items").get()!.n);
        }
      }
      await once(events, "change");
    }
  } finally {
    events.close();
  }
}

async function many(h: Awaited<ReturnType<typeof home>>, sessions: number, each: number) {
  for (let s = 0; s < sessions; s++) {
    let body = "";
    for (let n = 0; n < each; n++)
      body +=
        typed("s" + s, `s${s}a${n}`, n * 3, `word typed ${s} ${n}`) +
        call("s" + s, `s${s}t${n}`, n * 3 + 1, `word call ${s} ${n} ` + "yam ".repeat(70)) +
        result("s" + s, `s${s}t${n}`, n * 3 + 2, `word result ${s} ${n} ` + "zest ".repeat(60));
    const log = await h.claude(`p${s % 7}/s${s}`, body);
    await utimes(log, 1, s + 1);
  }
}

test("fill 4 erasing and switching off during a fill hold, and the service finds what grows", async (t) => {
  const h = await home(t);
  await many(h, 72, 32);
  const scan = h.scan("record", { readers: 2 });
  const worker = service(t, scan);
  const finished = done(worker);
  const local = await switches(h.settings);
  const during = await writing(scan.record);
  // Change the switches before waiting for three separate turns to erase.
  await local.apply([{ id: "s7", revision: "a", on: false }], Date.parse(at(30)));
  await local.apply([{ id: "s7", revision: "b", on: true }], Date.parse(at(90)));
  await local.apply([{ id: "s11", revision: "a", on: false }], Date.parse(at(30)));
  // From another process, as the commands do it, while entries are being written.
  forgetHistory(scan.record, "session", "s3");
  forgetHistory(scan.record, "project", "p4");
  const ids = ["claude-s5a1", "claude-run-s5t1", "claude-s70a1"];
  forgetIds(scan.record, ids);
  await finished;
  const total = count(scan.record);
  assert.ok(during < total, `erased during the fill (${during} of ${total})`);
  // The same logs under the same rules, read with nothing happening meanwhile.
  await scanHistory(h.scan("calm", { readers: 1, order: "path" }));
  forgetHistory(h.scan("calm").record, "session", "s3");
  forgetHistory(h.scan("calm").record, "project", "p4");
  forgetIds(h.scan("calm").record, ids);
  const calm = dump(h.scan("calm").record);
  const live = dump(scan.record);
  // A limit already in force leaves no per-entry tombstone for a message never stored.
  same({ ...live, removed: [] }, { ...calm, removed: [] }, "calm");
  assert.ok(live.entries.length > 3000);
  const left = (session: string) => live.entries.filter((entry) => entry.session === session);
  assert.equal(left("s3").length, 0);
  assert.equal(left("s5").length, 62);
  assert.equal(live.entries.filter((entry) => entry.project === "p4").length, 0);
  assert.equal(left("s7").length, 24);
  // The oldest logs are read last: these two were not read when their switches changed.
  assert.equal(left("s11").length, 20);
  await absent(scan.record, "typed 3 ", "call 3 ", "result 3 ", "result 5 1 ", "typed 4 ");
  await absent(scan.record, "call 7 10 ", "result 7 29 ", "call 11 10 ", "result 11 31 ");
  // What is written to a log now is found without a pass over the others being due.
  const log = join(h.projects, "p1/s1.jsonl");
  const next = done(worker);
  await appendFile(log, typed("s1", "late", 500, "word arrives"));
  await next;
  assert.ok(bodies(scan.record).includes("word arrives"));
  assert.equal(historyRunning(scan.record), true);
  worker.kill("SIGTERM");
  assert.deepEqual(await once(worker, "exit"), [0, null]);
  assert.equal(historyRunning(scan.record), false);
  const folder = historyFolder(scan.record);
  assert.deepEqual(await readdir(folder), ["history.gate", "history.service", "history.sqlite"]);
  await deleteHistory(scan.record);
  await assert.rejects(readdir(folder), { code: "ENOENT" });
});

test("fill 5 killed at any moment, the next start loses nothing and repeats nothing", async (t) => {
  const h = await home(t);
  await many(h, 60, 24);
  await tangle(h);
  await scanHistory(h.scan("whole", { readers: 1, order: "path" }));
  const whole = dump(h.scan("whole").record);
  const scan = h.scan("record", { readers: 3 });
  for (let i = 0; i < 3; i++) {
    const worker = service(t, scan);
    const exit = once(worker, "exit");
    await writing(scan.record, worker);
    assert.deepEqual(await exit, [null, "SIGKILL"]);
  }
  const worker = service(t, scan);
  await done(worker);
  worker.kill("SIGTERM");
  await once(worker, "exit");
  same(dump(scan.record), whole, "after kills");
});

test("fill 6 a reader that can write nothing reads while the service runs and after it stops", async (t) => {
  const h = await home(t);
  await many(h, 60, 24);
  const scan = h.scan("record", { readers: 2 });
  const folder = historyFolder(scan.record);
  const read = () =>
    Number(
      execFileSync(
        process.execPath,
        [
          "--permission",
          "--allow-fs-read=" + folder,
          "--input-type=module",
          "-e",
          `
      import { DatabaseSync } from "node:sqlite";
      const path=process.argv[1];
      if(process.permission.has("fs.write",path)) throw Error("writable");
      using db = new DatabaseSync(path,{readOnly:true, timeout:5000});
      console.log(db.prepare("SELECT count(*) AS n FROM words WHERE words MATCH 'typed'").get().n);
    `,
          historyFile(scan.record),
        ],
        { encoding: "utf8" },
      ),
    );
  const worker = service(t, scan);
  const finished = done(worker);
  await writing(scan.record);
  assert.ok(read() > 0);
  await finished;
  assert.equal(read(), 60 * 24);
  worker.kill("SIGTERM");
  await once(worker, "exit");
  // As in a sandbox: the folder and the file can be read and not written.
  chmodSync(historyFile(scan.record), 0o400);
  chmodSync(folder, 0o500);
  try {
    assert.equal(read(), 60 * 24);
    await assert.rejects(writeFile(join(folder, "probe"), ""), { code: "EACCES" });
  } finally {
    chmodSync(folder, 0o700);
  }
});

test("fill 7 a log read on keeps no name given while its session was off", async (t) => {
  const h = await home(t);
  const log = await h.claude("a/s1", said("s1", "a1", 1, "word one"));
  const scan = h.scan("record");
  await scanHistory(scan);
  const local = await switches(h.settings);
  await local.apply([{ id: "s1", revision: "a", on: false }], Date.parse(at(2)));
  await local.apply([{ id: "s1", revision: "b", on: true }], Date.parse(at(4)));
  // The rename has no time of its own. The row before it was read by the pass before.
  await appendFile(log, title("s1", "Hidden name") + said("s1", "a2", 5, "word two"));
  assert.equal(await scanHistory(scan), 1);
  const now = dump(scan.record);
  assert.deepEqual(
    now.entries.map((entry) => entry.body),
    ["word one", "word two"],
  );
  assert.deepEqual(
    now.sessions.map((session) => session.title),
    [null],
  );
  await absent(scan.record, "Hidden name");
  await appendFile(log, title("s1", "Shown name"));
  await scanHistory(scan);
  assert.deepEqual(
    dump(scan.record).sessions.map((session) => session.title),
    ["Shown name"],
  );
});

test("reader and discovery budgets follow the available cores and listing time", () => {
  assert.deepEqual([1, 2, 3, 4, 8, 12, 32].map(readersFor), [1, 1, 1, 2, 4, 6, 6]);
  assert.equal(discoveryDelay(12), 30000);
  assert.equal(discoveryDelay(1250), 125000);
});

test("a missing session, a vanished log and a denied open do not lose later rows", async (t) => {
  const h = await home(t);
  const log = await h.claude("a/bad", typed("s1", "first", 1, "word restored"));
  const good = await h.claude(
    "a/good",
    line({ type: "user", uuid: "none", timestamp: at(1), message: { content: "no session" } }) +
      typed("s2", "later", 2, "word later"),
  );
  const scan = h.scan("record");
  const fill = new HistoryFill(scan);
  t.after(() => fill.close());
  chmodSync(log, 0);
  try {
    await fill.pass(undefined, [good, log, join(h.projects, "missing.jsonl")]);
    assert.deepEqual(bodies(scan.record), ["word later"]);
  } finally {
    chmodSync(log, 0o600);
  }
  assert.equal(await fill.pass(), 1);
  assert.equal(count(scan.record), 2);
});

test("only the first pass says how many logs are left", async (t) => {
  const h = await home(t);
  const scan = h.scan("record", { readers: 1 });
  const names = Array.from({ length: 40 }, (_, n) => `s${n}`);
  const write = (n: number) =>
    names.map((name) => typed(name, `${name}-${n}`, n, "word ".repeat(12_000)));
  const paths = await Promise.all(write(1).map((text, n) => h.claude(`p/${names[n]}`, text)));
  let left: number[] = [];
  const fill = new HistoryFill(scan, () => {
    using db = new DatabaseSync(historyFile(scan.record), { readOnly: true });
    left.push(historyProgress(db)!.left);
  });
  t.after(() => fill.close());
  await fill.pass();
  assert.ok(left.length > 1 && left[0]! > 0);
  assert.equal(left.at(-1), 0);
  left = [];
  await Promise.all(write(2).map((text, n) => appendFile(paths[n]!, text)));
  await fill.pass();
  assert.ok(left.length > 1);
  assert.deepEqual(new Set(left), new Set([0]));
});

test("new and growing logs take the next reader before the oldest log", async (t) => {
  const h = await home(t);
  const oldest = await h.claude("p/old", typed("s1", "old", 1, "word oldest"));
  const grow = await h.claude("p/growing", typed("s2", "grew", 2, "word before"));
  const recent = await h.codex("newest", child("newest") + prompt(3, "word newest"));
  for (const [i, path] of [oldest, grow, recent].entries()) await utimes(path, 1, i + 1);
  const scan = h.scan("record", { readers: 1 });
  let arrived = false;
  const fill = new HistoryFill(scan, () => {
    if (arrived) return;
    arrived = true;
    using db = new DatabaseSync(historyFile(scan.record), { readOnly: true });
    assert.equal(db.prepare("SELECT body FROM entries").get()?.body, "word newest");
    const fresh = join(h.projects, "p/new.jsonl");
    writeFileSync(fresh, typed("s3", "new", 4, "word new"));
    writeFileSync(grow, typed("s2", "growth", 5, "word growth"), { flag: "a" });
    fill.changed(fresh);
    fill.changed(grow);
  });
  t.after(() => fill.close());
  await fill.pass();
  using db = new DatabaseSync(historyFile(scan.record), { readOnly: true });
  const entries = db
    .prepare("SELECT body FROM entries ORDER BY rowid")
    .all()
    .map((row) => row.body);
  assert.equal(entries.length, 5);
  assert.equal(entries.at(-1), "word oldest");
});

test("history watches setup roots, helpers, archives and titles and ignores other files", async (t) => {
  const h = await home(t);
  const state = join(h.root, "session-state");
  await mkdir(state);
  await mkdir(h.sessions);
  const expected = [
    join(h.projects, "fresh/main.jsonl"),
    join(h.projects, "fresh/main/subagents/agent-b.jsonl"),
    join(h.projects, "fresh/main/subagents/workflows/wf_1/agent-c.jsonl"),
    join(h.sessions, "2020/01/01/rollout-1.jsonl.zst"),
    join(h.root, "session_index.jsonl"),
    join(state, "nest/events.jsonl"),
    join(state, "nest/workspace.yaml"),
  ];
  const found = new Set<string>();
  const heard = Promise.withResolvers<void>();
  const close = watchLogs(
    [join(h.projects, "*"), h.sessions, state],
    (path) => {
      if (!path) return;
      found.add(path);
      if (expected.every((one) => found.has(one))) heard.resolve();
    },
    heard.reject,
    true,
  );
  t.after(close);
  for (const path of expected) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(join(dirname(path), "notes.txt"), "ignored");
    await writeFile(path, "");
  }
  await heard.promise;
  assert.deepEqual([...found].sort(), expected.sort());
});

test("each reader asks Git once per existing folder and asks again next pass", async (t) => {
  const h = await home(t);
  const path = join(h.root, "git");
  const saved = process.env.PATH;
  const calls = join(h.root, "calls");
  await writeFile(
    path,
    `#!/bin/sh
if [ "$3" = rev-parse ]; then echo "$2" >> "$COUNT_GIT"; fi
PATH="$REAL_PATH" exec git "$@"
`,
    { mode: 0o700 },
  );
  process.env.PATH = h.root + ":" + saved;
  process.env.REAL_PATH = saved;
  process.env.COUNT_GIT = calls;
  t.after(() => {
    process.env.PATH = saved;
    delete process.env.REAL_PATH;
    delete process.env.COUNT_GIT;
  });
  const fill = new HistoryFill(h.scan("record", { readers: 1, projects: {} }));
  t.after(() => fill.close());
  for (const n of [1, 2]) {
    for (const i of [0, 1, 2]) {
      const cwd = i === 2 ? join(h.root, "gone") : h.root;
      await h.claude(
        "p/" + n + i,
        line({ ...JSON.parse(typed("s1", "id" + n + i, n, "word git")), cwd }),
      );
    }
    await fill.pass();
    assert.deepEqual((await readFile(calls, "utf8")).trim().split("\n"), Array(n).fill(h.root));
  }
});

test("a changed redaction list invalidates work before the next commit", async (t) => {
  const h = await home(t);
  await h.claude("a/first", typed("s1", "first", 1, "word first"));
  await h.claude("b/next", typed("s2", "second", 2, "word lilac"));
  let changed = false;
  const scan = h.scan("record", { readers: 1, order: "path" });
  const fill = new HistoryFill(scan, () => {
    if (!changed) writeFileSync(join(h.settings, "remove.txt"), "lilac\n");
    changed = true;
  });
  t.after(() => fill.close());
  await fill.pass();
  assert.equal(count(scan.record), 2);
  await absent(scan.record, "lilac");
});

test("a same-log call enters the index complete and a resumed prompt finds its earlier reply", async (t) => {
  const h = await home(t);
  const scan = h.scan("record");
  const path = await h.claude(
    "p/log",
    said("s1", "reply", 1, "word earlier") + said("s1", "later", 3, "word latest"),
  );
  await scanHistory(scan);
  {
    using db = new DatabaseSync(historyFile(scan.record));
    db.exec(`CREATE TRIGGER incomplete BEFORE INSERT ON items WHEN new.kind='run' AND new.result IS NULL
      BEGIN SELECT RAISE(ABORT,'unjoined call'); END;
      CREATE TRIGGER twice BEFORE UPDATE OF result ON items BEGIN SELECT RAISE(ABORT,'second insertion'); END;`);
    const resume = String(db.prepare("SELECT resume FROM logs").get()?.resume);
    assert.ok(!resume.includes("word"));
    assert.equal(JSON.parse(resume).state.replies.length, 2);
  }
  await appendFile(
    path,
    typed("s1", "question", 2, "word before") +
      call("s1", "tool", 4, "word call") +
      result("s1", "tool", 5, "word result"),
  );
  await scanHistory(scan);
  const { entries } = dump(scan.record);
  assert.equal(entries.find((e) => e.kind === "run")?.result, "word result");
  assert.equal(entries.find((e) => e.kind === "typed")?.answering, "word earlier");
});

test("a table from an earlier store is rebuilt without losing removals, limits or links", async (t) => {
  const h = await home(t);
  const scan = h.scan("record");
  await mkdir(historyFolder(scan.record));
  {
    using db = new DatabaseSync(historyFile(scan.record));
    db.exec(`CREATE TABLE entries(id TEXT PRIMARY KEY);
      CREATE TABLE removed(id TEXT PRIMARY KEY);
      INSERT INTO removed VALUES('claude-gone');
      CREATE TABLE helpers(child TEXT PRIMARY KEY,parent TEXT);
      INSERT INTO helpers VALUES('twig','nest');
      CREATE TABLE limits(scope TEXT PRIMARY KEY,until TEXT);
      INSERT INTO limits VALUES('all','${at(2)}');`);
  }
  await h.claude(
    "p/log",
    typed("s1", "old", 1, "word old") +
      typed("s1", "gone", 2, "word removed") +
      typed("s1", "new", 3, "word new"),
  );
  await scanHistory(scan);
  const store = dump(scan.record);
  assert.equal(store.helpers[0]?.parent, "nest");
  assert.equal(store.entries.length, 1);
  assert.equal(store.entries[0]?.body, "word new");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { connect, switches } from "../src/connect.ts";
import { HistoryFill, historyFile, scanHistory } from "../src/history-store.ts";
import { openRecord } from "../src/open.ts";
import { past } from "../src/past.ts";
import { pastHelp, type PastName } from "../src/past-tools.ts";
import { sessionHelp } from "../src/session-help.ts";
import { day, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

const line = (row: object) => JSON.stringify(row) + "\n";
const row = (n: number, content: unknown, type = "user") => ({
  uuid: "u" + n,
  timestamp: day(n),
  sessionId: "kiln",
  origin: { kind: "human" },
  type,
  message: { content },
});
const agent = (n: number, text: string) => row(n, [{ type: "text", text }], "assistant");
const names = ["past_find", "past_grep", "past_read", "past_typed"] as const;
async function setup(t: TestContext, ...extra: object[]) {
  const root = await mkdtemp(join(tmpdir(), "past-"));
  t.after(async () => {
    await chmod(dirname(historyFile(record)), 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  const settings = join(root, "settings");
  const record = join(root, "record");
  const env = {
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: record,
    GROVEMEMORY_TIME_ZONE: "America/Chicago",
  };
  const roots = ["projects", "sessions", "session-state"].map((name) => join(root, name));
  await mkdir(settings);
  async function write(path: string, ...rows: object[]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, rows.map(line).join(""));
  }
  await write(
    join(roots[0]!, "pots/kiln.jsonl"),
    { type: "custom-title", sessionId: "kiln", customTitle: "Porcelain wheel" },
    row(1, "blue permit"),
    agent(2, "blue question?"),
    row(3, "blue glaze"),
    row(
      4,
      [{ type: "tool_use", name: "Bash", input: { command: "blue mix" }, id: "mix" }],
      "assistant",
    ),
    agent(5, "blue waiting"),
    row(7, [{ type: "tool_result", tool_use_id: "mix", content: "finished batch" }]),
    row(8, "last piece"),
    ...extra,
  );
  await write(join(roots[0]!, "pots/kiln/subagents/agent-a.jsonl"), {
    ...agent(9, "clay helper"),
    isSidechain: true,
  });
  await write(
    join(roots[1]!, "2031/04/01/rollout-date-fern.jsonl"),
    {
      timestamp: day(1),
      type: "session_meta",
      payload: { id: "fern", source: "cli", timestamp: day(1) },
    },
    {
      timestamp: day(2),
      type: "event_msg",
      payload: { type: "user_message", message: "fern leaf" },
    },
  );
  await write(
    join(roots[2]!, "reed/events.jsonl"),
    { id: "e1", timestamp: day(1), type: "session.start", data: { sessionId: "reed" } },
    {
      id: "e2",
      timestamp: day(3),
      type: "user.message",
      data: { clientTurnId: "t", content: "reed stem" },
    },
  );
  await write(join(roots[0]!, "pots/auto.jsonl"), {
    ...agent(10, "automatic work"),
    sessionId: "auto",
    origin: undefined,
    isNonInteractive: true,
  });
  await scanHistory({
    roots,
    settings,
    record,
    readers: 1,
    projects: { kiln: "pots", fern: "leaves", reed: "leaves" },
  });
  const file = historyFile(record);
  const call = async (name: PastName, input: object = {}, session?: string) => {
    const answer = await past(name, input, env, session);
    const text = answer.content[0]!.text;
    assert.equal(answer.isError, false, text);
    return text;
  };
  return { settings, record, env, roots, file, call };
}

test("past 1 ranked exchanges and title matches", async (t) => {
  const { call } = await setup(t);
  const text = await call("past_find", { query: "blue" });
  assert.match(text, /^#.*person · typed\n> blue glaze/m);
  assert.match(text, /Last reply #.*"Porcelain wheel" · agent · said\n> blue waiting/);
  assert.match(text, /^#.*"Porcelain wheel" · agent · run\n> Bash\n> command\n> blue mix/m);
  assert.match(
    await call("past_find", { query: "glaze" }),
    /> blue glaze\nLast reply #.*\n> blue waiting\nNext typed #.*\n> last piece/,
  );
  assert.match(
    await call("past_find", { query: "about PORCELAIN wheel please" }),
    /Newest typed in matching sessions\n#.*\n> last piece\n#.*\n> blue glaze\nLast reply #.*\n> blue waiting/,
  );
});

test("past 2 ordered regex pages and recovery after timeout", async (t) => {
  const { call, file, env } = await setup(t);
  const text = await call("past_grep", { pattern: "^blue " });
  assert.match(text, /4 matches[\s\S]*blue permit[\s\S]*blue question\?[\s\S]*blue waiting/);
  assert.match(await call("past_grep", { pattern: "batch$" }), /\n> finished batch/);
  for (const text of [
    await call("past_find", { query: "batch" }),
    await call("past_read", { session: "kiln", at: day(4) }),
  ])
    assert.match(text, /\n> Bash\n> command\n> blue mix\nFinished \(\d+ ms\)\n> finished batch/);
  {
    using db = new DatabaseSync(file);
    db.prepare("UPDATE items SET body=? WHERE id='claude-u1'").run("a".repeat(80) + "!");
  }
  const error = await past("past_grep", { pattern: "^(a+)+$" }, env, undefined, 100);
  assert.ok(error.isError);
  assert.match(error.content[0]!.text, /too long/);
  assert.match(await call("past_grep", { pattern: "piece" }), /last piece/);
});

test("past 3 typed chronologically across sessions and within one", async (t) => {
  const { call } = await setup(t);
  const all = await call("past_typed", { from: day(2), to: day(8) });
  assert.match(all, /fern leaf[\s\S]*blue glaze/);
  assert.match(all, /reed stem/);
  assert.doesNotMatch(all, /permit|last piece|waiting/);
  const one = await call("past_typed", { session: "kiln" });
  assert.match(one, /blue permit[\s\S]*blue glaze[\s\S]*last piece/);
  assert.doesNotMatch(one, /fern leaf|reed stem/);
});

test("past 4 keeps parallel calls until a later message", async (t) => {
  const calls = ["sift", "weigh"].map((command) => ({
    type: "tool_use",
    name: "Bash",
    input: { command },
    id: command,
  }));
  const { call } = await setup(t, row(11, calls, "assistant"), agent(12, "batch ready"));
  const snapshot = await call("past_read", { at: day(11) });
  assert.match(snapshot, /sift\nNo result recorded[\s\S]*weigh\nNo result recorded/);
  const later = await call("past_read", { at: day(12) });
  assert.match(later, /batch ready/);
  assert.doesNotMatch(later.split("Recent sessions")[0]!, /sift|weigh/);
});

test("past 4 around a number, from a moment and outstanding calls", async (t) => {
  const { call, file } = await setup(t);
  const entry = Number(/#(\d+)/.exec(await call("past_find", { query: "glaze" }))![1]);
  assert.match(
    await call("past_read", { entry, before: 1, after: 1 }),
    /blue question[\s\S]*blue glaze[\s\S]*blue mix/,
  );
  const onward = await call("past_read", { session: "kiln", at: day(5) });
  assert.match(onward, /blue mix[\s\S]*blue waiting[\s\S]*last piece/);
  assert.doesNotMatch(onward, /fern/);
  const snapshot = await call("past_read", { at: day(6) });
  assert.match(
    snapshot,
    /blue mix\nStill running until Apr 7, (?:2031, )?4:00 AM[\s\S]*blue waiting/,
  );
  assert.match(snapshot, /fern leaf/);
  assert.match(snapshot, /reed stem/);
  assert.doesNotMatch(snapshot, /finished batch|last piece/);
  assert.doesNotMatch(
    (await call("past_read", { at: day(7) })).split("Recent sessions")[0]!,
    /blue mix/,
  );
  using db = new DatabaseSync(file);
  assert.match(await call("past_read", { at: day(6) }), /blue mix\nStill running/);
  db.exec("UPDATE items SET durationMs=NULL,result=NULL WHERE kind='run'");
  const recent = await call("past_read", { at: day(6) });
  assert.match(recent, /blue waiting/);
  assert.doesNotMatch(recent.split("Recent sessions")[0]!, /blue mix|Still running/);
  assert.match(await call("past_read", { at: day(4) }), /blue mix\nNo result recorded/);
  assert.doesNotMatch(await call("past_find", { query: "mix" }), /Still running/);
  db.prepare("UPDATE items SET body=? WHERE n=?").run("bonfire ".repeat(500) + "tail", entry);
  const first = await call("past_read", { entry });
  const next = JSON.parse(/Use past_read (\{.*?\})/.exec(first)![1]!);
  assert.equal(next.entry, entry);
  assert.match(first, /bonfire .*\[…\]\n> .*tail/);
  assert.match(await call("past_read", next), /tail/);
});

test("past 4 reads one long entry in full, or its rest in one call", async (t) => {
  const words = Array.from({ length: 1500 }, (_, i) => "tile" + i).join(" ");
  const { file, call } = await setup(t, agent(11, words));
  using db = new DatabaseSync(file, { readOnly: true });
  const entry = Number(
    db.prepare("SELECT rowid FROM entries WHERE body LIKE 'tile0 %'").get()!.rowid,
  );
  const around = await call("past_read", { entry });
  assert.ok(!around.includes("tile750 "));
  const start = Number(/"start":(\d+)/.exec(around)![1]);
  const rest = await call("past_read", { entry, start });
  assert.ok(rest.endsWith(words.slice(start)));
  const whole = await call("past_read", { entry, before: 0, after: 0 });
  assert.ok(whole.endsWith("\n> " + words));
});

test("past 4 pages through an entry larger than an answer", async (t) => {
  const words = Array.from({ length: 6000 }, (_, i) => "tile" + i).join(" ");
  const { file, call } = await setup(t, agent(11, words));
  using db = new DatabaseSync(file, { readOnly: true });
  const entry = Number(
    db.prepare("SELECT rowid FROM entries WHERE body LIKE 'tile0 %'").get()!.rowid,
  );
  let read = "";
  let calls = 0;
  for (let start: number | undefined = 0; start !== undefined; calls++) {
    const page = await call("past_read", { entry, start });
    assert.ok(page.length < 29000);
    const next = /\[…\]\nUse past_read .*"start":(\d+)\} for more\.$/.exec(page);
    read += page.slice(page.indexOf("\n> ") + 3, next?.index);
    start = next ? Number(next[1]) : undefined;
  }
  assert.ok(read === words);
  assert.equal(calls, 2);
});

test("past 5 shared filters, local time, source and session identity", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-01") });
  const { call } = await setup(t);
  const filter = {
    session: "kiln",
    project: "pots",
    harness: "claude-code",
    from: day(3),
    to: day(4),
  };
  for (const name of names) {
    const args =
      name === "past_find"
        ? { query: "blue" }
        : name === "past_grep"
          ? { pattern: "blue" }
          : name === "past_read"
            ? { at: day(1) }
            : {};
    const text = await call(name, { ...args, ...filter });
    assert.match(text, /#\d+ Apr 3, 2031, 4:00 AM claude-code "Porcelain wheel" · person · typed/);
    assert.doesNotMatch(text, /permit|waiting|mix/);
    for (const mismatch of [
      { session: "reed" },
      { project: "leaves" },
      { harness: "codex" },
      { to: day(3) },
    ])
      assert.doesNotMatch(await call(name, { ...args, ...filter, ...mismatch }), /blue glaze/);
  }
  assert.match(await call("past_find", { query: "automatic" }), /unattended run/);
  assert.match(await call("past_find", { query: "clay" }), /helper a/);
  assert.match(await call("past_typed", { harness: "copilot" }), /copilot reed/);
});

test("past 6 permission text stays in its audience on every path", async (t) => {
  const { call, env } = await setup(t);
  const record = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said(
    "permit",
    1,
    { text: "blue permit", permission: { all: false, sensitive: false } },
    { session: "kiln", id: "claude-u1" },
  )) {
    if (item.kind === "decision") item.message = "claude-u1";
    await record.add(item);
  }
  await record.finishChanges();
  for (const name of names) {
    const args =
      name === "past_find"
        ? { query: "blue" }
        : name === "past_grep"
          ? { pattern: "blue" }
          : name === "past_read"
            ? { session: "kiln", at: day(1) }
            : {};
    for (const caller of ["fern", undefined]) {
      const text = await call(name, args, caller);
      assert.match(text, /left out/);
      assert.match(text, /give no permission/);
      assert.doesNotMatch(text, /blue permit/);
    }
    assert.match(await call(name, args, "kiln"), /blue permit/);
  }
});

test("plain and JSON calls read the same local history", async (t) => {
  const { env, settings } = await setup(t);
  await connect(settings, "kiln", true);
  function run(name: string, ...args: string[]) {
    const result = spawnSync(process.execPath, ["src/grovememory.ts", "session", name, ...args], {
      env: { ...env, CLAUDE_CODE_SESSION_ID: "kiln" },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  const found = run("past_find", "blue", "glaze");
  assert.match(found, /blue glaze/);
  assert.equal(found, run("past_find", '{"query":"blue glaze"}'));
  assert.equal(run("past_grep", "--", "--help"), run("past_grep", '{"pattern":"--help"}'));
  assert.equal(
    run("past_read", "42", "--before", "0", "--after", "0"),
    run("past_read", '{"entry":42,"before":0,"after":0}'),
  );
  assert.equal(run("past_typed", "--session", "kiln"), run("past_typed", '{"session":"kiln"}'));
});

test("past 7 local stdio and session CLI, server settings and switches", async (t) => {
  const { env, settings, file } = await setup(t);
  await connect(settings, "kiln", true);
  await writeFile(join(settings, "server"), "https://invalid.invalid");
  await chmod(file, 0o400);
  await chmod(dirname(file), 0o500);
  const cli = (key: string) =>
    spawnSync(process.execPath, ["src/grovememory.ts", "session", "past_typed"], {
      env: { ...env, [key]: "kiln" },
      encoding: "utf8",
    });
  for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "COPILOT_AGENT_SESSION_ID"]) {
    const result = cli(key);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /blue glaze/);
  }
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["src/stdio.ts"],
      env: { ...env, CLAUDE_CODE_SESSION_ID: "kiln" },
    }),
  );
  t.after(() => client.close());
  const tools = (await client.listTools()).tools;
  for (const name of names) {
    assert.ok(sessionHelp(settings).includes(name));
    assert.ok(tools.find((tool) => tool.name === name)!.description!.startsWith(pastHelp[name][0]));
    assert.match(tools.find((tool) => tool.name === name)!.description!, /what_holds/);
  }
  const read = async () =>
    JSON.stringify(await client.callTool({ name: "past_typed", arguments: {} }));
  assert.match(await read(), /reed stem/);
  await writeFile(join(settings, "off"), "");
  assert.match(await read(), /is off/);
  assert.equal(cli("CODEX_THREAD_ID").status, 1);
  await rm(join(settings, "off"));
  await (await switches(settings)).apply([{ id: "kiln", on: false, revision: "1" }], 1);
  assert.match(await read(), /is off/);
  assert.equal(cli("COPILOT_AGENT_SESSION_ID").status, 1);
});

test("past 8 only the store is needed without logs, models or a record", async (t) => {
  const { call, roots, record, file } = await setup(t);
  for (const root of [...roots, record]) await rm(root, { recursive: true, force: true });
  assert.match(await call("past_typed"), /blue glaze/);
  assert.deepEqual(await readdir(dirname(file)), ["history.gate", "history.sqlite"]);
  await assert.rejects(readdir(record), { code: "ENOENT" });
});

test("past 9 incomplete and stopped history reported by all tools", async (t) => {
  const { file, call, record, roots, settings } = await setup(t);
  using db = new DatabaseSync(file);
  // A stale service id can belong to a live process after a restart.
  db.prepare("INSERT OR REPLACE INTO meta VALUES('service',?)").run(process.pid);
  assert.match(await call("past_typed"), /service is not running/);
  const fill = new HistoryFill({ record, roots, settings, service: true, readers: 1 });
  try {
    await fill.pass();
    assert.doesNotMatch(await call("past_typed"), /service is not running/);
  } finally {
    await fill.close();
  }
  db.prepare("UPDATE meta SET value=? WHERE name='progress'").run(
    JSON.stringify({ left: 3, logs: 4, at: day(1) }),
  );
  for (const name of names) {
    const text = await call(
      name,
      name === "past_find"
        ? { query: "blue" }
        : name === "past_grep"
          ? { pattern: "blue" }
          : name === "past_read"
            ? { at: day(3) }
            : {},
    );
    assert.match(text, /still being filled. 3 logs left/);
    assert.match(text, /service is not running/);
  }
});

test("local history refusals identify bad inputs privately", async (t) => {
  const { env, settings } = await setup(t);
  await connect(settings, "marker", true);
  function refusal(...args: string[]) {
    const result = spawnSync(process.execPath, ["src/grovememory.ts", "session", ...args], {
      env: { ...env, CLAUDE_CODE_SESSION_ID: "marker" },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /marker/);
    return result.stderr;
  }
  assert.match(refusal("past_grep", "marker("), /Invalid regular expression: Unterminated group/);
  assert.match(refusal("past_find", "blue", "--from", "marker"), /Invalid date/);
});

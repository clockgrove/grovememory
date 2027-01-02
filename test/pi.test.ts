import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { historyFile, scanHistory } from "../src/history-store.ts";
import { copyIn } from "../src/logs.ts";
import type { PastName } from "../src/past-tools.ts";
import { past } from "../src/past.ts";
import { shellAgents } from "../src/agents.ts";
import { piSessions, piTranscript } from "../src/pi.ts";

const at = (n: number) => new Date(Date.UTC(2031, 2, 1, 0, 0, n)).toISOString();
const header = (id: string, n = 0, extra: object = {}) =>
  JSON.stringify({
    type: "session",
    version: 3,
    id,
    timestamp: at(n),
    cwd: "/garden/terrace",
    ...extra,
  }) + "\n";
const row = (n: number, parent: number, type: string, extra: object) =>
  JSON.stringify({
    type,
    id: "e" + n,
    parentId: parent ? "e" + parent : null,
    timestamp: at(n),
    ...extra,
  }) + "\n";
const message = (n: number, parent: number, role: string, content: unknown, extra: object = {}) =>
  row(n, parent, "message", { message: { role, content, timestamp: Date.parse(at(n)), ...extra } });
const text = (text: string) => ({ type: "text", text });

test("Pi history searches every branch, joins results, separates unattended prompts and recognizes forks", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "pi-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const record = join(settings, "record");
  const root = join(settings, "sessions");
  const project = join(root, "--garden-terrace--");
  await mkdir(project, { recursive: true });
  const path = join(project, "2031-03-01T00-00-00-000Z_bud.jsonl");
  const fork = join(project, "2031-03-01T00-00-09-000Z_leaf.jsonl");
  const start =
    message(1, 0, "user", [text("choose seedlings")]) +
    message(2, 1, "assistant", [
      text("Inspecting soil"),
      { type: "toolCall", id: "probe", name: "bash", arguments: { command: "inspect ground" } },
    ]) +
    message(3, 2, "toolResult", [text("clay found")], {
      toolCallId: "probe",
      toolName: "bash",
      isError: true,
    });
  const body =
    header("bud") +
    start +
    message(4, 3, "bashExecution", undefined, {
      command: "echo tulip",
      output: "tulip petals",
      exitCode: 0,
    }) +
    message(5, 3, "user", "other branch") +
    message(6, 5, "system", "system text") +
    message(7, 6, "custom", "extension text") +
    row(8, 7, "session_info", { name: "Winter crops" });
  await writeFile(path, body);
  await writeFile(
    fork,
    header("leaf", 9, { parentSession: path }) + start + message(10, 3, "user", "fork request"),
  );
  assert.deepEqual(await copyIn(fork), { session: "leaf", of: "bud", until: at(9) });
  const scan = () =>
    scanHistory({ record, settings, roots: [root], readers: 1, decisionsSince: at(0) });
  await scan();
  const twig = join(project, "2031-03-01T00-00-18-000Z_twig.jsonl");
  await writeFile(
    twig,
    header("twig", 18, { parentSession: fork }) +
      start +
      message(10, 3, "user", "fork request") +
      message(19, 10, "user", "second fork"),
  );
  const more =
    ["print", "json", "tui"]
      .map(
        (mode, i) =>
          row(11 + i * 2, 8, "custom", { customType: "grovememory-unattended", data: { mode } }) +
          message(12 + i * 2, 11 + i * 2, "user", "script " + mode),
      )
      .join("") + message(17, 12, "user", "back to terminal");
  await appendFile(path, more);
  await scan();
  assert.equal(await scan(), 0);
  const call = async (name: PastName, args: object = {}) => {
    const response = await past(
      name,
      { harness: "pi", ...args },
      { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings },
      "bud",
    );
    const result = response.content[0]!.text;
    assert.equal(response.isError, false, result);
    return result;
  };
  const typed = await call("past_typed");
  assert.match(typed, /pi "Winter crops"/);
  assert.match(typed, /pi "fork request"/);
  assert.match(typed, /Answering .*\n> Inspecting soil\nTyped:\n> fork request/);
  assert.doesNotMatch(typed, /system text|script |extension text|echo tulip/);
  assert.match(
    await call("past_find", { query: "seedlings", project: "terrace" }),
    /pi "Winter crops"/,
  );
  const grep = await call("past_grep", { pattern: "clay found" });
  assert.match(grep, /pi "Winter crops"/);
  const read = await call("past_read", { entry: Number(/#(\d+)/.exec(grep)![1]), session: "bud" });
  for (const part of [
    'pi "Winter crops"',
    "Inspecting soil",
    "inspect ground",
    "clay found",
    "echo tulip",
    "tulip petals",
  ])
    assert.ok(read.includes(part), read);
  assert.doesNotMatch(
    await call("past_grep", { pattern: "clay found", harness: "codex" }),
    /pi "Winter crops"/,
  );
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  const rows = db.prepare("SELECT session,kind,body,failed FROM entries ORDER BY at").all();
  assert.deepEqual(
    rows.filter((r) => r.kind === "typed").map((r) => r.body),
    ["choose seedlings", "other branch", "fork request", "back to terminal", "second fork"],
  );
  assert.deepEqual(
    rows.filter((r) => r.kind === "said" || r.kind === "typed").map((r) => r.session),
    ["bud", "bud", "bud", "leaf", "bud", "twig"],
  );
  assert.deepEqual(
    rows.filter((r) => r.kind === "run").map((r) => r.failed),
    [1, 0],
  );
  assert.equal(await readFile(path, "utf8"), body + more);
});

test("Pi session folders honor overrides and unknown versions are reported without writing", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "pi-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const old = process.env;
  process.env = { ...old };
  t.after(() => {
    process.env = old;
  });
  process.env.PI_CODING_AGENT_DIR = settings;
  delete process.env.PI_CODING_AGENT_SESSION_DIR;
  assert.equal(piSessions(), join(settings, "sessions"));
  await writeFile(
    join(settings, "settings.json"),
    JSON.stringify({ sessionDir: join(settings, "local") }),
  );
  assert.equal(piSessions(), join(settings, "local"));
  const root = join(settings, "moved");
  process.env.PI_CODING_AGENT_SESSION_DIR = root;
  assert.equal(piSessions(), root);
  await mkdir(join(root, "tree"), { recursive: true });
  const path = join(root, "tree", "later.jsonl");
  const body = header("later", 0, { version: 4 }) + message(1, 0, "user", "unknown prompt");
  await writeFile(path, body);
  const warnings: string[] = [];
  t.mock.method(console, "error", (line: string) => warnings.push(line));
  const record = join(settings, "record");
  await scanHistory({ settings, record, roots: [root], readers: 1 });
  assert.deepEqual(warnings, ["Skipping unknown Pi session format: " + path]);
  assert.equal(await readFile(path, "utf8"), body);
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  assert.equal(db.prepare("SELECT count(*) AS n FROM entries").get()?.n, 0);
});

test("Pi indexes a flat fork without its original and follows the branch being answered", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "pi-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const root = join(settings, "flat");
  const old = process.env;
  process.env = { ...old, PI_CODING_AGENT_SESSION_DIR: root };
  t.after(() => {
    process.env = old;
  });
  await mkdir(root);
  const path = join(root, "2031-03-01_leaf.jsonl");
  const record = join(settings, "record");
  await writeFile(
    path,
    header("leaf", 4, { parentSession: "/orchard/2031-02-01_bud.jsonl" }) +
      message(1, 0, "user", "before the fork") +
      message(2, 1, "assistant", "Shall I plant ochre?") +
      message(3, 1, "assistant", "Another branch") +
      message(5, 2, "user", "yes"),
  );
  assert.equal(await piTranscript("leaf"), path);
  await scanHistory({ settings, record, roots: [root], readers: 1 });
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  assert.deepEqual(
    db
      .prepare("SELECT body FROM entries ORDER BY at")
      .all()
      .map((r) => r.body),
    ["before the fork", "Shall I plant ochre?", "Another branch", "yes"],
  );
  const reply = db.prepare("SELECT answering,answeringAt FROM entries WHERE body='yes'").get();
  assert.equal(reply?.answering, "Shall I plant ochre?");
  assert.equal(reply?.answeringAt, at(2));
});

test("Pi strips expanded file and skill blocks from typed prompts and titles", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "pi-"));
  t.after(() => rm(settings, { recursive: true, force: true }));
  const record = join(settings, "record");
  const root = join(settings, "logs");
  await mkdir(root);
  const file = '<file name="plants.md">\nprivate notes\n</file>\n';
  const skill =
    '<skill name="garden" location="/garden/SKILL.md">\nprivate instructions\n</skill>\n';
  await writeFile(
    join(root, "2031-03-01_bud.jsonl"),
    header("bud") +
      message(1, 0, "user", [text(file), text(skill + "choose bulbs")]) +
      message(2, 1, "user", file) +
      message(3, 2, "user", file + "show planting time"),
  );
  await scanHistory({ settings, record, roots: [root], readers: 1, decisionsSince: at(0) });
  const response = await past(
    "past_typed",
    { harness: "pi" },
    { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings },
    "other",
  );
  const result = response.content[0]!.text;
  assert.match(result, /pi "choose bulbs"/);
  assert.match(result, /show planting time/);
  assert.doesNotMatch(result, /private|<file|<skill/);
});

test("Pi follows the decision agents in sorted shell lookup", () => {
  const names = shellAgents.map((agent) => agent.harness);
  assert.deepEqual(names, [...new Set(names)].sort());
  assert.deepEqual(
    shellAgents.filter((agent) => agent.searchOnly).map((agent) => agent.harness),
    ["pi"],
  );
});

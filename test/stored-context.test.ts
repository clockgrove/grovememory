import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { switches } from "../src/connect.ts";
import {
  forgetHistory,
  forgetIds,
  historyFile,
  redactHistory,
  scanHistory,
} from "../src/history-store.ts";

const at = (n: number) => new Date(Date.UTC(2031, 3, 1, 0, 0, n)).toISOString();
const line = (row: object) => JSON.stringify(row) + "\n";
const claude = (n: number, type: string, extra: object = {}) =>
  line({ sessionId: "loom", timestamp: at(n), uuid: "u" + n, type, ...extra });
const said = (n: number, text: string) =>
  claude(n, "assistant", { message: { model: "ash", content: [{ type: "text", text }] } });
const phone = (n: number) =>
  claude(n, "user", {
    promptSource: "sdk",
    origin: { kind: "human" },
    message: { content: "Yes" },
  });
const title = (n: number, customTitle: string) => claude(n, "custom-title", { customTitle });
const untimed = (customTitle: string) =>
  line({ sessionId: "loom", type: "custom-title", customTitle });
const cx = (n: number, type: string, payload: object) => line({ timestamp: at(n), type, payload });
const meta = (id = "loom", source = "cli") =>
  cx(0, "session_meta", { id, source, timestamp: at(0) });
const answer = (n: number, text: string) =>
  cx(n, "response_item", {
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text }],
  });
const prompt = (n: number) => cx(n, "event_msg", { type: "user_message", message: "Yes" });
const cp = (n: number, type: string, data: object, agentId?: string) =>
  line({ timestamp: at(n), type, data, id: "c" + n, agentId });
const start = cp(0, "session.start", { sessionId: "loom" });
const reply = (n: number, content: string) => cp(n, "assistant.message", { content });
const user = (n: number) => cp(n, "user.message", { clientTurnId: "t", content: "Yes" });

async function setup(t: TestContext) {
  const settings = await mkdtemp(join(tmpdir(), "loom-"));
  t.after(() => rm(settings, { recursive: true }));
  const record = join(settings, "record");
  const roots = ["projects", "sessions", "session-state"].map((name) => join(settings, name));
  const logs = [
    "projects/room/loom.jsonl",
    "sessions/2031/04/01/rollout-loom.jsonl.zst",
    "session-state/moved/events.jsonl",
  ].map((name) => join(settings, name));
  for (const path of logs) await mkdir(dirname(path), { recursive: true });
  const [a, b, c] = logs as [string, string, string];
  async function write(first: string, second: string, third: string) {
    await writeFile(a, first);
    await writeFile(b, zstdCompressSync(second));
    await writeFile(c, third);
  }
  const scan = () => scanHistory({ record, settings, roots, projects: { loom: "cloth" } });
  const file = historyFile(record);
  function rows(fields: string, where = "") {
    using db = new DatabaseSync(file, { readOnly: true });
    return db
      .prepare("SELECT " + fields + " FROM entries " + where + " ORDER BY harness,at")
      .all()
      .map((row) => Object.values(row));
  }
  async function names(name: string) {
    await writeFile(
      join(settings, "session_index.jsonl"),
      line({ id: "loom", thread_name: "First" }) +
        line({ id: "loom", thread_name: name + " index" }),
    );
    await writeFile(join(dirname(c), "workspace.yaml"), "name: " + name + " workspace\n");
  }
  return { settings, record, write, scan, rows, names, file, a, b, c };
}

test("stored 1 identifies every harness including archived rollouts", async (t) => {
  const h = await setup(t);
  await h.write(said(1, "one"), meta() + answer(1, "two"), start + reply(1, "three"));
  assert.equal(await h.scan(), 3);
  assert.equal(await h.scan(), 0);
  assert.deepEqual(h.rows("harness,body"), [
    ["claude-code", "one"],
    ["codex", "two"],
    ["copilot", "three"],
  ]);
});

test("stored 2 refreshes titles independently of log checkpoints", async (t) => {
  const h = await setup(t);
  await h.write(
    title(0, "Early") + said(1, "one") + phone(2),
    meta() + answer(1, "two") + prompt(2),
    start + reply(1, "three") + user(2),
  );
  await h.scan();
  assert.deepEqual(h.rows("title").flat(), ["Early", "Early", null, null, null, null]);
  await appendFile(h.a, title(3, "Late"));
  await h.names("Late");
  await h.scan();
  assert.deepEqual(h.rows("title").flat(), [
    "Late",
    "Late",
    "Late index",
    "Late index",
    "Late workspace",
    "Late workspace",
  ]);
  await h.names("Last");
  assert.equal(await h.scan(), 0);
  assert.deepEqual(h.rows("title").flat(), [
    "Late",
    "Late",
    "Last index",
    "Last index",
    "Last workspace",
    "Last workspace",
  ]);
});

test("stored 2 keeps untimed Claude titles after a removal cutoff", async (t) => {
  const h = await setup(t);
  forgetHistory(h.record, "before", at(0));
  await h.write(untimed("Early") + said(1, "one") + phone(2), meta(), start);
  await h.scan();
  assert.deepEqual(h.rows("title").flat(), ["Early", "Early"]);
  await appendFile(h.a, untimed("Late"));
  await h.scan();
  assert.deepEqual(h.rows("title").flat(), ["Late", "Late"]);
});

test("stored 3 revises unattended status across passes and retains helpers", async (t) => {
  const h = await setup(t);
  await h.write(
    said(1, "one"),
    meta("loom", "exec") + prompt(1),
    start + cp(1, "assistant.message", { content: "three" }, "finch"),
  );
  await h.scan();
  await writeFile(
    join(dirname(h.a), "other.jsonl"),
    claude(2, "user", { promptSource: "sdk", message: { content: "script" } }),
  );
  await h.scan();
  assert.deepEqual(h.rows("kind,helper,unattended"), [
    ["said", "", 1],
    ["message", "", 1],
    ["message", "", 1],
    ["said", "finch", 0],
  ]);
  await appendFile(h.a, phone(3));
  await h.scan();
  assert.deepEqual(h.rows("kind,unattended", "WHERE harness='claude-code'"), [
    ["said", 0],
    ["message", 0],
    ["typed", 0],
  ]);
});

test("stored 4 keeps phone typing and the reply before each prompt", async (t) => {
  const h = await setup(t);
  await h.write(
    said(1, "one") + said(4, "later") + phone(2),
    meta() + answer(1, "two") + prompt(2),
    start +
      reply(1, "three") +
      user(2) +
      cp(3, "assistant.turn_start", {}) +
      reply(4, "working") +
      cp(5, "assistant.turn_start", {}) +
      cp(6, "user.message", { delivery: "queued", content: "Later" }) +
      cp(7, "user.message", { delivery: "steering", content: "Now" }),
  );
  await h.scan();
  assert.deepEqual(h.rows("body,answering,answeringAt,model", "WHERE kind='typed'"), [
    ["Yes", "one", at(1), "ash"],
    ["Yes", "two", at(1), null],
    ["Yes", "three", at(1), null],
    ["Later", "three", at(1), null],
    ["Now", "working", at(4), null],
  ]);
});

test("stored 5 cleans titles and replies on write, redact-again and removal", async (t) => {
  const h = await setup(t);
  const list = join(h.settings, "remove.txt");
  await writeFile(list, "jasper\n");
  await h.write(said(1, "jasper marigold") + phone(2) + title(3, "jasper marigold"), meta(), start);
  await h.scan();
  const fields = () => h.rows("title,answering", "WHERE kind='typed'").flat();
  assert.equal(fields().length, 2);
  for (const field of fields()) assert.match(String(field), /^\[private:[a-f0-9]+\] marigold$/);
  await appendFile(list, "marigold\n");
  await redactHistory(h.record, h.settings);
  assert.equal((await readFile(h.file)).includes("marigold"), false);
  forgetHistory(h.record, "before", at(2));
  assert.equal(fields()[1], null);
  forgetIds(h.record, ["claude-u2"]);
  assert.deepEqual(fields(), []);
  forgetHistory(h.record, "session", "loom");
  await appendFile(h.a, phone(5));
  await h.scan();
  assert.deepEqual(h.rows("*"), []);
});

test("stored 6 excludes switched-off context and removed projects under every harness", async (t) => {
  const h = await setup(t);
  const local = await switches(h.settings);
  await local.apply([{ id: "loom", revision: "a", on: false }], Date.parse(at(2)));
  await local.apply([{ id: "loom", revision: "b", on: true }], Date.parse(at(4)));
  const write = () =>
    h.write(
      said(1, "one") +
        untimed("hidden before") +
        said(2, "hidden") +
        untimed("hidden between") +
        title(3, "hidden") +
        said(3, "hidden") +
        untimed("hidden after") +
        phone(4),
      meta() + answer(1, "two") + answer(2, "hidden") + prompt(4),
      start + reply(1, "three") + reply(2, "hidden") + user(4),
    );
  await write();
  await writeFile(
    join(h.settings, "session_index.jsonl"),
    line({ id: "loom", thread_name: "hidden", updated_at: at(3) }),
  );
  await h.scan();
  assert.deepEqual(h.rows("answering", "WHERE kind='typed'").flat(), ["one", "two", "three"]);
  assert.equal((await readFile(h.file)).includes("hidden"), false);
  forgetHistory(h.record, "exclude", "cloth");
  await write();
  await h.names("hidden");
  await h.scan();
  assert.deepEqual(h.rows("*"), []);
  assert.equal((await readFile(h.file)).includes("hidden"), false);
});

test("stored 6 rejects a trailing rename while the switch is off", async (t) => {
  const h = await setup(t);
  const local = await switches(h.settings);
  await local.apply([{ id: "loom", revision: "a", on: false }], Date.parse(at(2)));
  await h.write(said(1, "one") + untimed("hidden trailing"), meta(), start);
  await h.scan();
  assert.deepEqual(h.rows("title"), [[null]]);
  await appendFile(h.a, said(3, "hidden"));
  await h.scan();
  assert.deepEqual(h.rows("title"), [[null]]);
});

test("stored 2 follows the title index from an explicit rollout directory", async (t) => {
  const h = await setup(t);
  await h.write("", meta() + prompt(1), start);
  const scan = () => scanHistory({ settings: h.settings, record: h.record, roots: [dirname(h.b)] });
  await h.names("Old");
  await scan();
  assert.deepEqual(h.rows("title"), [["Old index"]]);
  await h.names("New");
  await scan();
  assert.deepEqual(h.rows("title"), [["New index"]]);
});

test("stored 5 clears answers copied from a removed project", async (t) => {
  for (const scope of ["project", "exclude"] as const) {
    const h = await setup(t);
    const linen = join(h.settings, "linen");
    const silk = join(h.settings, "silk");
    for (const dir of [linen, silk]) execFileSync("git", ["init", "-q", dir]);
    const inFolder = (row: string, cwd: string) => line({ ...JSON.parse(row), cwd });
    const item = (n: number, text: string) =>
      cx(n, "event_msg", {
        type: "item_completed",
        item: { type: "AgentMessage", content: [{ type: "Text", text }] },
      });
    const context = (name: string) => ({
      cwd: join(h.settings, "gone", name),
      repository: "mill/" + name,
    });
    await h.write(
      inFolder(said(1, "Which weave?"), linen) + inFolder(phone(3), silk),
      meta() +
        cx(1, "turn_context", { cwd: linen }) +
        item(2, "Which weave?") +
        cx(3, "turn_context", { cwd: silk }) +
        item(4, "Or colour?") +
        prompt(5),
      cp(0, "session.start", { sessionId: "loom", context: context("linen") }) +
        reply(1, "Which weave?") +
        cp(2, "session.context_changed", context("silk")) +
        user(3),
    );
    await scanHistory({
      settings: h.settings,
      record: h.record,
      roots: [dirname(h.a), dirname(h.b), dirname(h.c)],
    });
    assert.deepEqual(h.rows("project,answering", "WHERE kind='typed'"), [
      ["silk", "Which weave?"],
      ["silk", "Which weave?\nOr colour?"],
      ["silk", "Which weave?"],
    ]);
    forgetHistory(h.record, scope, "linen");
    assert.deepEqual(
      h.rows("project,body,answering,answeringAt,model"),
      Array(3).fill(["silk", "Yes", null, null, null]),
    );
    assert.equal((await readFile(h.file)).includes("Which weave?"), false);
  }
});

test("stored 5 clears inherited answers when their source session is erased", async (t) => {
  const h = await setup(t);
  const copy = { ...JSON.parse(said(1, "Which weave?")), forkedFrom: { sessionId: "loom" } };
  const fork = (row: object) => line({ ...row, sessionId: "fork" });
  await writeFile(
    join(dirname(h.a), "fork.jsonl"),
    fork(copy) +
      fork(JSON.parse(phone(2))) +
      fork(JSON.parse(said(3, "Which thread?"))) +
      fork(JSON.parse(phone(4))),
  );
  const base = meta() + answer(1, "Which yarn?");
  await writeFile(h.b, zstdCompressSync(base));
  await writeFile(
    join(dirname(h.b), "rollout-spool.jsonl"),
    cx(2, "session_meta", {
      source: "cli",
      id: "spool",
      history_base: { thread_id: "loom", end_byte_offset: Buffer.byteLength(base) },
    }) + prompt(3),
  );
  await h.scan();
  assert.deepEqual(h.rows("session,answering", "WHERE kind='typed'"), [
    ["fork", "Which weave?"],
    ["fork", "Which thread?"],
    ["spool", "Which yarn?"],
  ]);
  forgetHistory(h.record, "session", "loom");
  assert.deepEqual(h.rows("session,body,answering,answeringAt,model", "WHERE kind='typed'"), [
    ["fork", "Yes", null, null, null],
    ["fork", "Yes", "Which thread?", at(3), "ash"],
    ["spool", "Yes", null, null, null],
  ]);
});

test("stored 5 removes a multipart reply that spans the cutoff", async (t) => {
  const h = await setup(t);
  const part = (n: number, text: string) =>
    cx(n, "event_msg", {
      type: "item_completed",
      item: { type: "AgentMessage", content: [{ type: "Text", text }] },
    });
  await h.write("", meta() + part(1, "Old") + part(3, "New") + prompt(4), start);
  await h.scan();
  const reply = () => h.rows("answering,answeringAt", "WHERE kind='typed'");
  assert.deepEqual(reply(), [["Old\nNew", at(3)]]);
  forgetHistory(h.record, "before", at(2));
  assert.deepEqual(reply(), [[null, null]]);
});

test("stored 6 keeps an untimed rename private after the switch comes back on", async (t) => {
  const h = await setup(t);
  const local = await switches(h.settings);
  await local.apply([{ id: "loom", revision: "a", on: false }], Date.parse(at(2)));
  await h.write(said(1, "one") + untimed("hidden"), meta(), start);
  await h.scan();
  await local.apply([{ id: "loom", revision: "b", on: true }], Date.parse(at(4)));
  await appendFile(h.a, said(5, "two"));
  await h.scan();
  assert.deepEqual(h.rows("title"), [[null], [null]]);
  await appendFile(h.a, untimed("visible"));
  await h.scan();
  assert.deepEqual(h.rows("title"), [["visible"], ["visible"]]);
});

test("stored 6 checks the repository of a Codex fork's missing parent checkout", async (t) => {
  for (const excluded of [true, false]) {
    const h = await setup(t);
    const base =
      cx(0, "session_meta", {
        id: "loom",
        source: "cli",
        cwd: join(h.settings, "gone"),
        git: { repository_url: "https://github.com/mill/linen.git" },
      }) + answer(1, "Which yarn?");
    await writeFile(h.b, zstdCompressSync(base));
    const scan = () =>
      scanHistory({ record: h.record, settings: h.settings, roots: [dirname(h.b)] });
    await scan();
    assert.deepEqual(h.rows("project,body"), [["linen", "Which yarn?"]]);
    if (excluded) forgetHistory(h.record, "exclude", "linen");
    await writeFile(
      join(dirname(h.b), "rollout-spool.jsonl"),
      cx(2, "session_meta", {
        source: "cli",
        id: "spool",
        history_base: { thread_id: "loom", end_byte_offset: Buffer.byteLength(base) },
      }) + prompt(3),
    );
    await scan();
    if (!excluded) {
      assert.deepEqual(h.rows("answering", "WHERE kind='typed'"), [["Which yarn?"]]);
      forgetHistory(h.record, "project", "linen");
    }
    assert.deepEqual(h.rows("session,body,answering,answeringAt"), [["spool", "Yes", null, null]]);
  }
});

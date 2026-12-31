import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { claudeEntries } from "../src/claude-entries.ts";
import { wholeResult } from "../src/entries.ts";
import { messagesIn } from "../src/logs.ts";
import { notMine } from "../src/not-mine.ts";

let folder: string;
beforeEach(async (t) => {
  const root = await mkdtemp(join(tmpdir(), "entries-"));
  (t as import("node:test").TestContext).after(() => rm(root, { recursive: true }));
  folder = join(root, "kiln");
});

const at = (n: number) => new Date(Date.UTC(2031, 0, 1, 0, 0, n)).toISOString();
const row = (n: number, type: string) => ({
  uuid: "u" + n,
  sessionId: "oven",
  timestamp: at(n),
  type,
});
const human = { kind: "human" };
const user = (n: number, content: unknown) => ({
  ...row(n, "user"),
  origin: human,
  message: { content },
});
const queued = (n: number, prompt: string, origin = human) => ({
  ...row(n, "attachment"),
  attachment: { type: "queued_command", origin, prompt },
});
const assistant = (n: number, ...content: unknown[]) => ({
  ...row(n, "assistant"),
  message: { model: "elm", content },
});
const text = (text: string) => ({ type: "text", text });
const call = (id: string, name = "Bash", input: unknown = { command: "ls" }) => ({
  type: "tool_use",
  name,
  id,
  input,
});
const result = (tool_use_id: string, content: unknown) => ({
  type: "tool_result",
  tool_use_id,
  content,
});
async function log(path: string, ...rows: unknown[]) {
  const file = join(folder, path);
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
}

test("each statement, call, peer and prompt has its own time and source", async () => {
  const peer = { kind: "peer" };
  const title = (customTitle: string) => ({ type: "custom-title", sessionId: "oven", customTitle });
  await log(
    "oven.jsonl",
    title("Old"),
    user(1, "Begin"),
    assistant(2, text("First"), call("c"), text("Second")),
    assistant(4, text("Later")),
    { ...queued(5, "Wait"), sentAtMs: Date.parse(at(3)) },
    { ...user(6, [text("Ready")]), origin: peer },
    queued(7, "Done", peer),
    queued(8, "Notice", { kind: "task-notification" }),
    title("Glaze"),
  );
  const options = { projects: { oven: "kiln" } };
  const entries = await claudeEntries([folder], options);
  assert.deepEqual(
    entries.map((e) => [e.kind, e.kind === "run" ? e.name : e.text, e.at]),
    [
      ["typed", "Begin", at(1)],
      ["said", "First", at(2)],
      ["run", "Bash", at(2)],
      ["said", "Second", at(2)],
      ["typed", "Wait", at(3)],
      ["said", "Later", at(4)],
      ["message", "Ready", at(6)],
      ["message", "Done", at(7)],
    ],
  );
  assert.equal(new Set(entries.map((e) => e.id)).size, 8);
  assert.deepEqual(await claudeEntries([folder], options), entries);
  for (const e of entries)
    assert.deepEqual(
      [e.harness, e.session, e.title, e.project],
      ["claude-code", "oven", "Glaze", "kiln"],
    );
  const wait = entries[4];
  assert.ok(wait?.kind === "typed");
  assert.deepEqual([wait.answering, wait.answeringAt, wait.model], ["FirstSecond", at(2), "elm"]);
});

test("completing parallel calls preserves ids and private cut context", async () => {
  await log("oven.jsonl", assistant(1, call("a"), call("b")));
  const pending = await claudeEntries([folder]);
  assert.deepEqual(
    pending.map((e) => e.kind === "run" && [e.name, e.input, e.running]),
    [
      ["Bash", { command: "ls" }, true],
      ["Bash", { command: "ls" }, true],
    ],
  );
  const first = "a".repeat(700),
    last = "z".repeat(400);
  const full = first + "omitted middle" + last;
  await log(
    "oven.jsonl",
    user(4, [result("b", [text("one"), text("two")]), { ...result("a", full), is_error: true }]),
  );
  const done = await claudeEntries([folder]);
  assert.deepEqual(
    done.map((e) => e.id),
    pending.map((e) => e.id),
  );
  const [a, b] = done;
  assert.ok(a?.kind === "run" && !a.running && b?.kind === "run" && !b.running);
  assert.deepEqual(
    [a.durationMs, a.failed, a.result, a[wholeResult]],
    [3000, true, first + "\n[cut from 1114 characters]\n" + last, full],
  );
  assert.ok(!JSON.stringify(a).includes("omitted middle"));
  assert.deepEqual([b.failed, b.result, b[wholeResult]], [false, "one\ntwo", undefined]);
});

test("answered questions replace the dialog and memory calls omit output", async () => {
  const questions = ["Size?", "Shape?", "Colour?"].map((question) => ({ question, options: [] }));
  await log(
    "oven.jsonl",
    assistant(1, call("ask", "AskUserQuestion", { questions })),
    {
      ...user(2, [result("ask", "answered")]),
      toolUseResult: { questions, answers: { "Size?": "tall", "Colour?": "blue" } },
    },
    assistant(
      3,
      call("s", "Bash", { command: "grovememory session what_holds" }),
      call("m", "mcp__grovememory__search_memory"),
      call("src", "Bash", { command: "node '/tools/session.ts' what_changed" }),
      call("note", "mcp__kiln__add_note"),
      call("other", "mcp__kiln__list"),
    ),
    user(4, [
      result("s", "hidden"),
      result("m", "hidden"),
      result("src", "hidden"),
      result("note", "saved"),
      result("other", "visible"),
    ]),
  );
  const entries = await claudeEntries([folder]);
  assert.deepEqual(
    entries.map((e) =>
      e.kind === "typed"
        ? [e.id, e.text, e.answering]
        : e.kind === "run" && !e.running && [e.name, e.durationMs, e.result, e[wholeResult]],
    ),
    [
      ["claude-u2-1", "tall", "Size?"],
      ["claude-u2-3", "blue", "Colour?"],
      ["Bash", 1000, undefined, undefined],
      ["mcp__grovememory__search_memory", 1000, undefined, undefined],
      ["Bash", 1000, undefined, undefined],
      ["mcp__kiln__add_note", 1000, "saved", undefined],
      ["mcp__kiln__list", 1000, "visible", undefined],
    ],
  );
});

test("typed ids match record input with both owner exclusions", async () => {
  const prefix = "A scripted opening for the kiln";
  await log(
    "oven.jsonl",
    user(1, "Keep"),
    { ...user(2, "Terminal"), promptSource: "typed" },
    queued(3, prefix + " now"),
    queued(4, "Continue"),
  );
  await writeFile(join(folder, "not-mine"), prefix);
  const options = { withoutTerminal: true, notMine: await notMine(folder) };
  const ids = (await messagesIn([folder], options)).map((m) => m.id);
  assert.deepEqual(ids, ["claude-u1", "claude-u4"]);
  assert.deepEqual(
    (await claudeEntries([folder], options)).filter((e) => e.kind === "typed").map((e) => e.id),
    ids,
  );
});

test("helper and unattended prompts are messages and their work is marked", async () => {
  await log(
    "oven/subagents/agent-clay.jsonl",
    ...[user(1, "Shape"), assistant(2, text("Shaped"))].map((r) => ({
      ...r,
      isSidechain: true,
      agentId: "clay",
    })),
  );
  await log(
    "batch.jsonl",
    ...[
      { ...user(3, "Load"), origin: undefined, promptSource: "sdk" },
      assistant(4, call("a")),
    ].map((r) => ({
      ...r,
      sessionId: "batch",
    })),
  );
  for (const path of [folder, join(dirname(folder), "*")]) {
    const entries = await claudeEntries([path]);
    assert.deepEqual(
      entries.map((e) => [e.kind, e.session, e.helper, e.unattended]),
      [
        ["message", "oven", "clay", undefined],
        ["said", "oven", "clay", undefined],
        ["message", "batch", undefined, true],
        ["run", "batch", undefined, true],
      ],
    );
  }
  assert.deepEqual(
    (await messagesIn([folder])).map((m) => m.text),
    [],
  );
});

test("a message typed from the phone stays typed, also in a session a script went on with", async () => {
  await log(
    "oven.jsonl",
    { ...user(1, "Paint the gate"), promptSource: "sdk" },
    assistant(2, text("Painted")),
    { ...user(3, "Load"), origin: undefined, promptSource: "sdk" },
  );
  assert.deepEqual(
    (await claudeEntries([folder])).map((e) => [e.kind, e.id, e.unattended]),
    [
      ["typed", "claude-u1", undefined],
      ["said", "claude-said-u2-0", undefined],
      ["message", "claude-u3", undefined],
    ],
  );
});

test("copies collapse by identity and summaries disappear", async () => {
  const rows = [
    user(1, "Start"),
    assistant(2, text("Checking"), call("a")),
    { ...user(3, "Hello"), origin: { kind: "peer" } },
  ];
  await log(
    "a.jsonl",
    ...rows.map((r) => ({
      ...r,
      sessionId: "fork",
      forkedFrom: { sessionId: "oven", messageUuid: r.uuid },
    })),
  );
  await log(
    "b.jsonl",
    ...rows,
    ...rows,
    user(4, [result("a", "ok")]),
    { ...user(5, "Summary"), isCompactSummary: true },
    { ...user(6, "Summary"), origin: { kind: "peer" }, isCompactSummary: true },
  );
  await log("moved.jsonl", ...rows.map((r) => ({ ...r, sessionId: "moved" })));
  assert.deepEqual(
    (await claudeEntries([folder])).map((e) => [
      e.session,
      e.kind,
      e.kind === "run" && !e.running ? e.result : undefined,
    ]),
    [
      ["oven", "typed", undefined],
      ["oven", "said", undefined],
      ["oven", "run", "ok"],
      ["oven", "message", undefined],
    ],
  );
});

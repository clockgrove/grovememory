import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { codexEntries } from "../src/codex-entries.ts";
import { copilotEntries } from "../src/copilot-entries.ts";
import { forgetHistory, historyFile, scanHistory } from "../src/history-store.ts";
import { messagesIn } from "../src/logs.ts";

const remote = "https://github.com/kiln/Oven.git";
const options = { notMine: () => false };
const at = (n: number) => new Date(Date.UTC(2032, 0, 1, 0, 0, n)).toISOString();

async function logs(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "metadata-"));
  t.after(() => rm(home, { recursive: true }));
  const gone = join(home, "gone");
  const sessions = join(home, "sessions");
  const state = join(home, "session-state");
  async function codex(id: string, source: unknown, cwd = gone, git?: object, turnCwd?: string) {
    const dir = join(sessions, "2032/01/01");
    await mkdir(dir, { recursive: true });
    const rows = [
      { type: "session_meta", payload: { id, source, cwd, git, timestamp: at(0) } },
      ...(turnCwd ? [{ type: "turn_context", payload: { cwd: turnCwd } }] : []),
      { type: "event_msg", payload: { type: "user_message", message: "Fire the clay." } },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Done." }],
        },
      },
    ];
    await writeFile(
      join(dir, `rollout-date-${id}.jsonl`),
      rows.map((row, i) => JSON.stringify({ ...row, timestamp: at(i) }) + "\n").join(""),
    );
  }
  async function copilot(sessionId: string, events: [string, object][]) {
    const dir = join(state, sessionId);
    await mkdir(dir, { recursive: true });
    const context = { cwd: gone, repository: "kiln/Oven", repositoryHost: "github.com" };
    events.unshift(["session.start", { sessionId, context }]);
    await writeFile(
      join(dir, "events.jsonl"),
      events
        .map(
          ([type, data], i) =>
            JSON.stringify({ type, data, id: sessionId + i, timestamp: at(i) }) + "\n",
        )
        .join(""),
    );
  }
  return { home, sessions, state, codex, copilot };
}
const typed = {
  content: "Paint it.",
  clientTurnId: "turn",
  delivery: "idle",
  parentAgentTaskId: "task",
};

test("metadata1 Codex helpers and missing worktrees use the clone's project", async (t) => {
  const f = await logs(t);
  const clone = join(f.home, "local");
  execFileSync("git", ["init", "-q", clone]);
  execFileSync("git", ["-C", clone, "remote", "add", "origin", remote]);
  await f.codex("live", "cli", clone);
  await f.codex("main", "cli", undefined, { repository_url: remote });
  await f.codex("child", { subagent: { thread_spawn: { parent_thread_id: "main" } } });
  const read = (projects = {}) => codexEntries([f.sessions], { ...options, projects });
  const entries = await read();
  assert.deepEqual(
    entries.map((e) => [e.session, e.kind, e.helper, e.project]),
    [
      ["child", "message", "child", "oven"],
      ["live", "typed", undefined, "oven"],
      ["main", "typed", undefined, "oven"],
      ["child", "said", "child", "oven"],
      ["live", "said", undefined, "oven"],
      ["main", "said", undefined, "oven"],
    ],
  );
  assert.deepEqual(
    (await read({ main: "Studio" })).filter((e) => e.session === "main").map((e) => e.project),
    ["studio", "studio"],
  );
});

test("metadata2 Copilot uses the session repository for a missing folder", async (t) => {
  const f = await logs(t);
  await f.copilot("nest", [
    ["user.message", typed],
    ["assistant.message", { content: "Done." }],
  ]);
  assert.deepEqual(
    (await copilotEntries([f.state], options)).map((e) => [e.kind, e.project]),
    [
      ["typed", "oven"],
      ["said", "oven"],
    ],
  );
});

test("metadataFolders limits repository fallback to the missing folder named by each context", async (t) => {
  const f = await logs(t);
  const other = join(f.home, "kettle");
  await f.copilot("moves", [
    ["user.message", typed],
    ["session.context_changed", { cwd: other }],
    ["assistant.message", { content: "Moved." }],
    ["session.context_changed", { cwd: f.home, repository: "kiln/Oven" }],
    ["user.message", typed],
    ["session.resume", { context: { cwd: other, repository: "kiln/Kettle" } }],
    ["user.message", typed],
    ["assistant.message", { content: "Resumed." }],
    ["session.context_changed", { cwd: join(f.home, "pot"), repository: "kiln/Pot" }],
    ["assistant.message", { content: "Moved again." }],
  ]);
  const home = join(f.home, "home");
  execFileSync("git", ["init", "-q", home]);
  execFileSync("git", ["-C", home, "remote", "add", "origin", remote]);
  const previous = process.env.HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  });
  process.env.HOME = home;
  await f.codex("existing", "cli", home, { repository_url: remote });
  await f.codex("moved", "cli", undefined, { repository_url: remote }, other);
  const codex = await codexEntries([f.sessions], options);
  const copilot = await copilotEntries([f.state], options);
  assert.deepEqual(
    codex.map((e) => [e.session, e.kind, e.project]),
    [
      ["existing", "typed", undefined],
      ["existing", "said", undefined],
      ["moved", "typed", undefined],
      ["moved", "said", undefined],
    ],
  );
  assert.deepEqual(
    copilot.map((e) => [e.kind, e.project]),
    [
      ["typed", "oven"],
      ["said", undefined],
      ["typed", undefined],
      ["typed", "kettle"],
      ["said", "kettle"],
      ["said", "pot"],
    ],
  );
});

test("metadata3 record messages still use folders and owner settings only", async (t) => {
  const f = await logs(t);
  await f.codex("main", "cli", undefined, { repository_url: remote });
  await f.copilot("nest", [["user.message", typed]]);
  for (const [folder, id] of [
    [f.sessions, "main"],
    [f.state, "nest"],
  ] as const) {
    assert.deepEqual(
      (await messagesIn([folder], options)).map((m) => m.project),
      [undefined],
    );
    assert.deepEqual(
      (await messagesIn([folder], { ...options, projects: { [id]: "Studio" } })).map(
        (m) => m.project,
      ),
      ["studio"],
    );
  }
});

test("metadata4 Copilot keeps one script prompt and marks only its session unattended", async (t) => {
  const f = await logs(t);
  await f.copilot("job", [
    ["assistant.message", { content: "Ready." }],
    [
      "user.message",
      {
        delivery: "idle",
        parentAgentTaskId: "task",
        content: "Bake it.",
        transformedContent: "Injected.",
      },
    ],
    ["tool.execution_start", { toolName: "build", toolCallId: "call" }],
    ["assistant.message", { content: "Done." }],
  ]);
  await f.copilot("manual", [
    ["user.message", typed],
    ["user.message", { delivery: "idle", agentMode: "interactive", content: "Again." }],
  ]);
  const scan = { settings: f.home, record: join(f.home, "record"), roots: [f.state] };
  await scanHistory(scan);
  using db = new DatabaseSync(historyFile(scan.record), { readOnly: true });
  assert.deepEqual(
    db
      .prepare("SELECT session, unattended FROM entries ORDER BY session")
      .all()
      .map(({ session, unattended }) => [session, unattended]),
    [...Array(4).fill(["job", 1]), ...Array(2).fill(["manual", 0])],
  );
  const entries = await copilotEntries([f.state], options);
  const rows = (id: string) =>
    entries
      .filter((e) => e.session === id)
      .map((e) => [e.kind, e.kind === "run" ? e.name : e.text, e.unattended]);
  assert.deepEqual(rows("job"), [
    ["said", "Ready.", true],
    ["message", "Bake it.", true],
    ["run", "build", true],
    ["said", "Done.", true],
  ]);
  assert.deepEqual(rows("manual"), [
    ["typed", "Paint it.", undefined],
    ["typed", "Again.", undefined],
  ]);
  assert.deepEqual(
    (await messagesIn([f.state], options)).map((m) => m.text),
    ["Paint it.", "Again."],
  );
});

test("history applies missing-folder project exclusions to helpers and idle prompts", async (t) => {
  const f = await logs(t);
  const scan = { settings: f.home, record: join(f.home, "record"), roots: [f.sessions, f.state] };
  const git = { repository_url: remote };
  const helper = { subagent: { thread_spawn: { parent_thread_id: "main" } } };
  await f.codex("main", "cli", undefined, git);
  await f.codex("child", helper);
  await f.copilot("job", [
    ["user.message", { delivery: "idle", content: "Bake it." }],
    ["assistant.message", { content: "Ready." }],
  ]);
  assert.equal(await scanHistory(scan), 3);
  assert.equal(await scanHistory(scan), 0);
  {
    using db = new DatabaseSync(historyFile(scan.record), { readOnly: true });
    assert.deepEqual(
      db
        .prepare("SELECT DISTINCT project FROM entries")
        .all()
        .map((r) => r.project),
      ["oven"],
    );
    assert.equal(
      db.prepare("SELECT body FROM entries WHERE session='job' AND kind='message'").get()?.body,
      "Bake it.",
    );
  }
  assert.equal(forgetHistory(scan.record, "exclude", "oven"), 6);
  await f.codex("later", helper);
  assert.equal(await scanHistory(scan), 1);
  using db = new DatabaseSync(historyFile(scan.record), { readOnly: true });
  assert.equal(db.prepare("SELECT 1 FROM entries").get(), undefined);
});

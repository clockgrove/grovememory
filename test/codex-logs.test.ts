import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { feed } from "../src/feed.ts";
import { filesOf, liveLogs, messagesFrom } from "../src/logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("the feeder saves only Codex typing with the preceding reply, project and time", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "rollout-"));
  const env = process.env;
  process.env = { ...env, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home, COPILOT_HOME: home };
  t.after(async () => {
    process.env = env;
    await rm(home, { recursive: true, force: true });
  });
  const day = join(home, "sessions", "2031", "03", "01");
  const settings = join(home, "settings");
  const cwd = join(home, "orchard");
  await mkdir(day, { recursive: true });
  await mkdir(settings);
  execFileSync("git", ["init", "-q", cwd]);
  const time = (n: number) => new Date(Date.UTC(2031, 2, 1, 0, n)).toISOString();
  const row = (n: number, type: string, payload: object) =>
    JSON.stringify({ timestamp: time(n), type, payload }) + "\n";
  const event = (n: number, type: string, message: string) =>
    row(n, "event_msg", { type, message });
  const heading = (id: string, source: unknown) =>
    row(0, "session_meta", { id, cwd, source, originator: "codex_cli_rs" });
  const main = join(day, "rollout-main.jsonl");
  const first = "Leave the pear trees.";
  const next = "Yes, keep them all.";
  const reply = "Even the saplings?";
  await writeFile(
    main,
    heading("fruit", "cli") +
      row(1, "response_item", {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Use the garden tools." }],
      }) +
      event(2, "user_message", first) +
      event(3, "agent_message", reply),
  );
  for (const source of ["exec", { subagent: { thread_spawn: { parent_thread_id: "fruit" } } }]) {
    const id = typeof source === "string" ? source : "child";
    const path = join(day, `rollout-${id}.jsonl`);
    await writeFile(path, heading(id, source) + event(1, "user_message", "Cut everything."));
    assert.deepEqual((await messagesFrom(path, 0)).messages, []);
  }
  assert.equal((await filesOf(liveLogs([]))).length, 3);
  assert.deepEqual((await messagesFrom(main, 0, { withoutTerminal: true })).messages, []);
  const { models } = scripted({ writes: { [first]: [], [next]: [] } });
  const stop = new AbortController();
  const saved = Promise.withResolvers<void>();
  const record = new MemoryRecord(
    new LocalFolder(join(home, "record")),
    testRedactor(),
    undefined,
    undefined,
    (item) => (written) => {
      if (!written || item.kind !== "message") return;
      if (item.text === first) saved.resolve();
      if (item.text === next) stop.abort();
    },
  );
  const running = feed(
    {
      folders: [],
      settings,
      openRecord: () => record,
      openSearch: async () => search,
      openModels: async () => models,
      nowCalled: async () => undefined,
    },
    AbortSignal.any([stop.signal, AbortSignal.timeout(6000)]),
  );
  try {
    await Promise.race([running, saved.promise]);
    await appendFile(
      main,
      row(4, "response_item", {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: next }],
      }) + event(4, "user_message", next),
    );
    await running;
  } finally {
    stop.abort();
    await running;
  }
  const messages = (await record.items())
    .filter((item) => item.kind === "message")
    .sort((a, b) => a.saidAt.localeCompare(b.saidAt));
  assert.deepEqual(
    messages.map(({ text, session, agent, project, saidAt, answering, answeringAt }) => [
      text,
      session,
      agent,
      project,
      saidAt,
      answering,
      answeringAt,
    ]),
    [
      [first, "fruit", "codex", "orchard", time(2), undefined, undefined],
      [next, "fruit", "codex", "orchard", time(4), reply, time(3)],
    ],
  );
});

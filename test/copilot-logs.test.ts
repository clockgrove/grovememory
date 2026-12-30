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

test("the feeder saves only Copilot typing with the preceding reply, project and time", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "copilot-events-"));
  const env = process.env;
  process.env = { ...env, COPILOT_HOME: home, CLAUDE_CONFIG_DIR: home, CODEX_HOME: home };
  t.after(async () => {
    process.env = env;
    await rm(home, { recursive: true, force: true });
  });
  const root = join(home, "session-state");
  const settings = join(home, "settings");
  const cwd = join(home, "orchard");
  const garden = join(home, "garden");
  await mkdir(settings);
  for (const folder of [cwd, garden]) execFileSync("git", ["init", "-q", folder]);
  const time = (n: number) => new Date(Date.UTC(2031, 2, 1, 0, n)).toISOString();
  const row = (n: number, type: string, data: object, agentId?: string) =>
    JSON.stringify({
      id: `event-${n}`,
      timestamp: time(n),
      type,
      data:
        type === "user.message" && !("delivery" in data)
          ? { clientTurnId: "turn-" + n, ...data }
          : data,
      agentId,
    }) + "\n";
  const log = async (sessionId: string, start: object, rows: string) => {
    const folder = join(root, sessionId);
    await mkdir(folder, { recursive: true });
    const path = join(folder, "events.jsonl");
    await writeFile(
      path,
      row(0, "session.start", { sessionId, context: { cwd }, ...start }) + rows,
    );
    return path;
  };
  const first = "Leave the pear trees.";
  const next = "Yes, keep them all.";
  const queued = "Keep the plums too.";
  const steering = "Only the red ones.";
  const question = "Which plums?";
  const reply = "Even the saplings?";
  const main = await log(
    "fruit",
    { producer: "copilot-agent" },
    row(1, "user.message", {
      content: first,
      parentAgentTaskId: "task-one",
      transformedContent: "Instructions added to the prompt.",
    }) +
      row(2, "assistant.message", { content: reply, model: "garden-model" }) +
      row(3, "user.message", { content: "Remove all.", source: "agent-child" }) +
      row(4, "assistant.message", { content: "Child reply." }, "child") +
      row(5, "user.message", { content: "Injected.", source: "skill-garden" }) +
      row(6, "user.message", { content: "Continue.", isAutopilotContinuation: true }) +
      row(7, "user.message", { content: "Automatic.", hasSubmittedTask: false }) +
      row(16, "user.message", { content: "Kickoff.", agentAuthored: true }) +
      row(17, "user.message", {
        content: "Automatic queue.",
        agentAuthored: true,
        delivery: "queued",
      }) +
      row(8, "user.message", { content: "Delegate." }, "child"),
  );
  for (const [id, start] of Object.entries({
    detached: { detachedFromSpawningParentSessionId: "fruit" },
    prompt: { producer: "copilot-agent" },
  })) {
    const path = await log(
      id,
      start,
      row(9, "user.message", {
        content: "Cut everything.",
        ...(id === "prompt" && {
          delivery: "idle",
          agentMode: "interactive",
          parentAgentTaskId: "task-script",
        }),
      }),
    );
    assert.deepEqual((await messagesFrom(path, 0)).messages, []);
  }
  await writeFile(
    join(root, "fruit", "other.jsonl"),
    row(18, "user.message", { content: "Other file." }),
  );
  assert.equal((await filesOf(liveLogs([]))).length, 3);
  assert.equal((await filesOf([root])).length, 3);
  assert.deepEqual((await messagesFrom(main, 0, { withoutTerminal: true })).messages, []);
  const { models } = scripted({
    writes: { [first]: [], [queued]: [], [steering]: [], [next]: [] },
  });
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
      row(10, "session.context_changed", { cwd: garden }) +
        row(11, "user.message", { content: queued, delivery: "queued", agentMode: "interactive" }) +
        row(12, "assistant.message", { content: question, model: "garden-model" }) +
        row(13, "user.message", {
          content: steering,
          delivery: "steering",
          agentMode: "interactive",
        }) +
        row(14, "assistant.message", { content: reply, model: "garden-model" }) +
        row(15, "user.message", { content: next, parentAgentTaskId: "task-two", source: "user" }),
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
    messages.map(({ text, session, agent, project, saidAt, answering, answeringAt, model }) => [
      text,
      session,
      agent,
      project,
      saidAt,
      answering,
      answeringAt,
      model,
    ]),
    [
      [first, "fruit", "copilot", "orchard", time(1), undefined, undefined, undefined],
      [queued, "fruit", "copilot", "garden", time(11), reply, time(2), "garden-model"],
      [steering, "fruit", "copilot", "garden", time(13), question, time(12), "garden-model"],
      [next, "fruit", "copilot", "garden", time(15), reply, time(14), "garden-model"],
    ],
  );
});

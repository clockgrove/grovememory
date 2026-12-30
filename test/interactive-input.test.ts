import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { messagesAfter, messagesFrom } from "../src/logs.ts";

const time = (n: number) => new Date(Date.UTC(2032, 2, 1, 0, n)).toISOString();

async function log(t: TestContext, first: object, ...rows: object[]) {
  const folder = await mkdtemp(join(tmpdir(), "interactive-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, first === pilot ? "events.jsonl" : "rollout-garden.jsonl");
  const lines = [first, ...rows].map(
    (row, n) => JSON.stringify({ timestamp: time(n), ...row }) + "\n",
  );
  await writeFile(path, lines.join(""));
  return path;
}

const pilot = { type: "session.start", data: { sessionId: "garden" } };
const idle = (id: string, data: object) => ({
  type: "user.message",
  id,
  data: { delivery: "idle", content: id, ...data },
});
const interactive = idle("Plant sage.", {
  agentMode: "interactive",
  parentAgentTaskId: "task-one",
});
const scripts = [
  idle("Missing.", {}),
  idle("Plan.", { agentMode: "plan" }),
  idle("Auto.", { agentMode: "autopilot" }),
];
const texts = async (path: string) => (await messagesFrom(path, 0)).messages.map((m) => m.text);

test("idle-interactive keeps Ctrl+Q without a client turn ID", async (t) => {
  assert.deepEqual(await texts(await log(t, pilot, interactive)), ["Plant sage."]);
});

test("idle-scripts stay excluded alone and between typed prompts", async (t) => {
  for (const script of scripts) assert.deepEqual(await texts(await log(t, pilot, script)), []);
  const path = await log(
    t,
    pilot,
    idle("Start.", { clientTurnId: "one" }),
    ...scripts,
    idle("End.", { clientTurnId: "two" }),
  );
  assert.deepEqual(await texts(path), ["Start.", "End."]);
});

const codex = {
  type: "session_meta",
  payload: { id: "garden", source: "cli", timestamp: time(0) },
};
const event = <T extends object>(payload: T) => ({ type: "event_msg", payload });
const completed = (item: object, thread_id = "garden") =>
  event({ type: "item_completed", thread_id, item });
const instructions = "Check the seed spacing.";
const review = completed({
  type: "EnteredReviewMode",
  id: "entry",
  target: { type: "custom", instructions },
  user_facing_hint: "Custom review",
});
const start = event({ type: "task_started", turn_attribution: { turn_trigger: null } });
const copy = completed(
  { type: "UserMessage", id: "copy", content: [{ type: "text", text: instructions }] },
  "review",
);
const automatic = event({ type: "task_started", turn_attribution: { turn_trigger: "exec" } });
const automatedPrompt = completed({
  type: "UserMessage",
  id: "auto",
  content: [{ type: "text", text: "Run daily." }],
});
const defaults = ["uncommittedChanges", "baseBranch", "commit"].map((type) =>
  completed({ type: "EnteredReviewMode", id: type, target: { type } }),
);

test("review-entry uses the original timestamp, session and preceding reply once", async (t) => {
  const answer = completed({
    type: "AgentMessage",
    id: "reply",
    content: [{ type: "Text", text: "Ready to sow?" }],
  });
  const path = await log(t, codex, answer, review, start, copy);
  const { messages } = await messagesFrom(path, 0);
  assert.deepEqual(
    messages.map((m) => [m.text, m.saidAt, m.session, m.answering, m.answeringAt]),
    [[instructions, time(2), "garden", "Ready to sow?", time(1)]],
  );
});

test("review-exclusions skip foreign UserMessage copies and preset targets", async (t) => {
  assert.deepEqual(await texts(await log(t, codex, ...defaults, start, copy)), []);
});

test("review-after-automation counts before its task starts", async (t) => {
  assert.deepEqual(
    await texts(await log(t, codex, automatic, automatedPrompt, review, start, copy)),
    [instructions],
  );
});

test("hook-agreement reads the same typed messages as the feeder", async (t) => {
  const cases = [
    [await log(t, pilot, ...scripts, interactive), "Plant sage."],
    [
      await log(t, codex, ...defaults, automatic, automatedPrompt, review, start, copy),
      instructions,
    ],
  ] as const;
  for (const [path, expected] of cases) {
    const { messages } = await messagesFrom(path, 0);
    assert.deepEqual(
      messages.map((m) => m.text),
      [expected],
    );
    assert.deepEqual(await messagesAfter(path, 0), messages);
  }
});

test("migrated-review saves the entry once and keeps a later identical prompt", async (t) => {
  for (const id of ["item-1", "original-entry"]) {
    const entry = completed({ ...review.payload.item, id });
    const migrated = completed({ ...copy.payload.item, id: "item-2" });
    const second = completed({ ...copy.payload.item, id: "item-3" });
    const later = completed({ ...copy.payload.item, id: "item-4" });
    const path = await log(t, codex, entry, start, migrated, second, start, later);
    const { messages } = await messagesFrom(path, 0);
    assert.deepEqual(
      messages.map((m) => [m.text, m.saidAt]),
      [
        [instructions, time(1)],
        [instructions, time(6)],
      ],
    );
    assert.deepEqual(await messagesAfter(path, 0), messages);
  }
});

test("saved-review recognizes older events and previously saved numbered copies", async (t) => {
  const older = event({ type: "user_message", message: instructions });
  const original = await log(
    t,
    codex,
    start,
    { ...older, timestamp: time(3) },
    { ...older, timestamp: time(4) },
  );
  const { messages } = await messagesFrom(original, 0);
  assert.equal(messages.length, 2);
  const entry = completed({ ...review.payload.item, id: "item-1" });
  const first = completed({ ...copy.payload.item, id: "item-2" });
  const second = completed({ ...copy.payload.item, id: "item-3" });
  const path = await log(t, codex, entry, start, first, second);
  for (const saved of [
    ...messages.map((m) => m.id),
    "codex-garden-item-2",
    "codex-garden-item-3",
  ]) {
    const remaining = await messagesFrom(path, 0, { hasLegacy: async (id) => id === saved });
    assert.deepEqual(remaining.messages, [], saved);
  }
});

test("fork-review keeps the first new review and the last inherited answer", async (t) => {
  const fork = { ...codex, payload: { ...codex.payload, forked_from_id: "parent" } };
  const inherited = event({ type: "task_started", started_at: 1 });
  const answer = completed({
    type: "AgentMessage",
    id: "reply",
    content: [{ type: "Text", text: "Ready to sow?" }],
  });
  const path = await log(
    t,
    fork,
    inherited,
    automatedPrompt,
    completed({ ...review.payload.item, id: "old" }),
    inherited,
    completed({ ...copy.payload.item, id: "item-2" }),
    answer,
    review,
    start,
    copy,
  );
  const { messages } = await messagesFrom(path, 0);
  assert.deepEqual(
    messages.map((m) => [m.text, m.saidAt, m.answering, m.answeringAt]),
    [[instructions, time(7), "Ready to sow?", time(6)]],
  );
  assert.deepEqual(await messagesAfter(path, 0), messages);
});

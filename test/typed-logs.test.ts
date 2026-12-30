import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { messagesAfter, messagesFrom, messagesIn } from "../src/logs.ts";

const time = (n: number) => new Date(Date.UTC(2032, 4, 1, 0, n)).toISOString();
const line = (n: number, row: object) => JSON.stringify({ timestamp: time(n), ...row }) + "\n";
const codex = (id = "main", forked_from_id?: string) =>
  line(0, {
    type: "session_meta",
    payload: { id, source: "cli", timestamp: time(0), forked_from_id },
  });
const prompt = (n: number, text: string, thread_id?: string) =>
  line(n, {
    type: "event_msg",
    payload: {
      type: "item_completed",
      thread_id,
      item: {
        type: "UserMessage",
        id: `input-${n}`,
        content: [{ type: "text", text }, ...(n === 4 ? [{ type: "image", url: "image" }] : [])],
      },
    },
  });
const event = (n: number, type: string, data: object = {}, agentId?: string) =>
  line(n, { id: `event-${n}`, type, data, agentId });
const pilot = (sessionId = "main") => event(0, "session.start", { sessionId });
const typed = (n: number, content: string, delivery = "idle") =>
  event(n, "user.message", { content, delivery, clientTurnId: `turn-${n}` });

async function logs(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "typed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = async (rows: string, path = "events.jsonl") => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, rows);
    return file;
  };
  return { write, root };
}
async function texts(path: string) {
  return (await messagesFrom(path, 0)).messages.map((m) => m.text);
}

test("Codex skips foreign review prompts", async (t) => {
  const { write } = await logs(t);
  const review = "Review the orchard.";
  const path = await write(
    codex() + prompt(1, review, "review") + prompt(2, review, "main") + prompt(3, "Older input."),
    "rollout-main.jsonl",
  );
  assert.deepEqual(await texts(path), [review, "Older input."]);
});

test("Codex skips only the init opening", async (t) => {
  const { write } = await logs(t);
  const init =
    "Generate a file named AGENTS.md that serves as a contributor guide for this repository.";
  const quote = "Explain this request: " + init;
  const path = await write(
    codex() +
      prompt(1, init + "\nMore instructions.", "main") +
      line(2, { type: "event_msg", payload: { type: "user_message", message: init } }) +
      prompt(3, quote, "main"),
    "rollout-main.jsonl",
  );
  assert.deepEqual(await texts(path), [quote]);
});

test("Codex starts a fresh reply after skipped commands", async (t) => {
  const { write } = await logs(t);
  const reply = (n: number, text: string) =>
    line(n, {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "AgentMessage", id: `reply-${n}`, content: [{ type: "Text", text }] },
      },
    });
  const path = await write(
    codex() +
      reply(1, "Trim the trees?") +
      prompt(2, "Review the orchard.", "review") +
      reply(3, "Review complete.") +
      prompt(4, "Thanks.", "main") +
      reply(5, "Pick the pears?") +
      prompt(
        6,
        "Generate a file named AGENTS.md that serves as a contributor guide for this repository.",
        "main",
      ) +
      line(7, { type: "event_msg", payload: { type: "agent_message", message: "Guide ready." } }) +
      prompt(8, "Show me.", "main"),
    "rollout-main.jsonl",
  );
  assert.deepEqual(
    (await messagesFrom(path, 0)).messages.map((m) => m.answering),
    ["Review complete.", "Guide ready."],
  );
});

test("Copilot skips bare commands", async (t) => {
  const { write } = await logs(t);
  const keep = [
    "/plan paint the gate green",
    "/etc/hosts is wrong",
    "/etc/hosts",
    "/plan\nKeep the fence.",
  ];
  const path = await write(
    pilot() +
      typed(1, "/init") +
      typed(2, "/check-gate", "queued") +
      keep.map((text, i) => typed(i + 3, text)).join(""),
  );
  assert.deepEqual(await texts(path), keep);
});

test("Copilot answers before the running turn", async (t) => {
  const { write } = await logs(t);
  const prefix =
    pilot() +
    event(1, "assistant.turn_start") +
    event(2, "assistant.message", { content: "First?", model: "early" }) +
    event(3, "user.message", { delivery: "steering", content: "Wait." }) +
    event(4, "assistant.turn_end") +
    typed(5, "Go.") +
    event(6, "assistant.turn_start") +
    event(7, "tool.execution_complete", { output: " ".repeat(1100000) }) +
    event(8, "assistant.turn_start", {}, "child") +
    event(9, "assistant.message", { content: "Later?", model: "late" });
  const path = await write(
    prefix +
      event(10, "user.message", { delivery: "steering", content: "Stop." }) +
      event(11, "assistant.turn_end") +
      typed(12, "Again.", "queued") +
      typed(13, "Done."),
  );
  const first = ["First?", time(2), "early"];
  const { messages } = await messagesFrom(path, 0);
  assert.deepEqual(
    messages.map((m) => [m.text, m.answering, m.answeringAt, m.model]),
    [
      ["Wait.", undefined, undefined, undefined],
      ["Go.", ...first],
      ["Stop.", ...first],
      ["Again.", ...first],
      ["Done.", "Later?", time(9), "late"],
    ],
  );
  assert.deepEqual(await messagesAfter(path, Buffer.byteLength(prefix)), messages.slice(2));
});

test("Copilot keeps the first call boundary for queued input across tool calls", async (t) => {
  const { write } = await logs(t);
  const prefix =
    pilot() +
    event(1, "assistant.turn_start") +
    event(2, "assistant.message", { content: "Ready?" }) +
    event(3, "assistant.turn_end") +
    typed(4, "Go.") +
    event(5, "assistant.turn_start") +
    event(6, "tool.execution_complete", { output: " ".repeat(1100000) }) +
    event(7, "assistant.message", { content: "Checking." }) +
    event(8, "assistant.turn_end") +
    event(9, "assistant.turn_start") +
    event(10, "assistant.message", { content: "Done." }) +
    event(11, "assistant.turn_end");
  const path = await write(
    prefix + typed(12, "Slow down.", "steering") + typed(13, "Wait.", "queued"),
  );
  const { messages } = await messagesFrom(path, 0);
  assert.deepEqual(
    messages.map((m) => m.answering),
    ["Ready?", "Checking.", "Ready?"],
  );
  assert.deepEqual(await messagesAfter(path, Buffer.byteLength(prefix)), messages.slice(1));
});

test("Typed messages survive resume and forks once", async (t) => {
  const { write, root } = await logs(t);
  const words = [
    "Plain.",
    "Two\nlines.",
    "Pasted block.",
    "With an image.",
    "Mid-turn.",
    "Resumed.",
    "Forked.",
  ];
  for (const isCodex of [true, false]) {
    const folder = isCodex ? "sessions" : "session-state";
    const path = (id: string) =>
      isCodex ? `${folder}/2032/05/01/rollout-${id}.jsonl` : `${folder}/${id}/events.jsonl`;
    const input = (i: number) =>
      isCodex
        ? prompt(i + 1, words[i]!, i === 6 ? "fork" : "main")
        : i === 3
          ? event(4, "user.message", {
              content: words[i],
              clientTurnId: "four",
              attachments: [{ type: "image" }],
            })
          : typed(i + 1, words[i]!, i === 4 ? "queued" : "idle");
    const original = [0, 1, 2, 3, 4].map(input).join("");
    await write(
      (isCodex ? codex() : pilot()) +
        original +
        (isCodex ? codex() : event(5.5, "session.resume")) +
        input(5),
      path("main"),
    );
    await write(
      (isCodex
        ? codex("fork", "main")
        : pilot("fork") +
          original +
          event(6, "session.info", { infoType: "fork", message: 'Forked from "Plain." (main…)' })) +
        input(6),
      path("fork"),
    );

    const messages = await messagesIn([join(root, folder)]);
    assert.deepEqual(
      messages.map((m) => m.text),
      words,
    );
  }
});

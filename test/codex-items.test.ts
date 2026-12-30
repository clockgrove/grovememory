import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { messagesAfter, messagesFrom, messagesIn } from "../src/logs.ts";

// Shortened Codex 0.177.3 rollout from the issue, before changing it to an interactive session.
const meta = {
  timestamp: "2026-12-30T08:24:33.700Z",
  ordinal: 0,
  type: "session_meta",
  payload: {
    session_id: "01a2c60d-0b03-7700-8121-847e97dcd75b",
    id: "01a2c60d-0b03-7700-8121-847e97dcd75b",
    timestamp: "2026-12-30T08:24:33.690Z",
    cwd: "/work/orchard",
    originator: "codex_exec",
    cli_version: "0.177.3",
    source: "exec",
    thread_source: "user",
  },
};
const start = {
  timestamp: "2026-12-30T08:24:34.300Z",
  ordinal: 1,
  type: "event_msg",
  payload: {
    type: "task_started",
    turn_attribution: {
      turn_id: "01a2c60d-0b21-7c70-a7f9-f0e503f9359b",
      turn_trigger: "exec",
      parent_turn_id: null,
      initiating_agent_path: null,
      root_turn_id: "01a2c60d-0b21-7c70-a7f9-f0e503f9359b",
    },
  },
};
const prompt = {
  timestamp: "2026-12-30T08:24:34.378Z",
  ordinal: 12,
  type: "event_msg",
  payload: {
    type: "item_completed",
    thread_id: "01a2c60d-0b03-7700-8121-847e97dcd75b",
    turn_id: "01a2c60d-0b21-7c70-a7f9-f0e503f9359b",
    item: {
      type: "UserMessage",
      id: "01a2c60d-0f48-7ab0-9dbc-eb857e729420",
      client_id: "b8d8760e-3f5d-4fce-8634-130e2ebcfa2b",
      content: [{ type: "text", text: "Leave the plum trees.", text_elements: [] }],
    },
    started_at_ms: 1798619074378,
    completed_at_ms: 1798619074378,
  },
};

const heading = (changes: object = {}) => ({
  ...meta,
  payload: { ...meta.payload, originator: "codex_cli_rs", source: "cli", ...changes },
});
const turn = (turn_trigger = "user") => ({
  ...start,
  payload: {
    ...start.payload,
    turn_attribution: { ...start.payload.turn_attribution, turn_trigger },
  },
});
const item = (
  id: string,
  text: string,
  timestamp = "2026-12-30T08:25:00.000Z",
  thread_id = meta.payload.id,
) => ({
  ...prompt,
  timestamp,
  payload: {
    ...prompt.payload,
    thread_id,
    item: { ...prompt.payload.item, id, content: [{ type: "text", text, text_elements: [] }] },
  },
});
const answer = (text: string, timestamp: string) => ({
  type: "event_msg",
  timestamp,
  payload: {
    type: "item_completed",
    item: { type: "AgentMessage", id: timestamp, content: [{ type: "Text", text }] },
  },
});
const jsonl = (...rows: object[]) => rows.map((row) => JSON.stringify(row) + "\n").join("");
async function rollout(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "sessions");
  const day = join(folder, "2026", "12", "30");
  await mkdir(day, { recursive: true });
  const path = join(day, "rollout-plum.jsonl");
  const read = (withoutTerminal = false) => messagesIn([folder], { withoutTerminal });
  const write = (...rows: object[]) => writeFile(path, jsonl(...rows));
  return { root, day, path, write, read };
}

test("interactive 0.177.3 rows retain time, project, reply and mid-turn text", async (t) => {
  const { root, write, read } = await rollout(t);
  const cwd = join(root, "orchard");
  execFileSync("git", ["init", "-q", cwd]);
  const at = "2026-12-30T08:24:42.000Z";
  const next = item("next", "Yes, ");
  await write(heading({ cwd }), turn(), prompt, answer("Even the seedlings?", at), {
    ...next,
    payload: {
      ...next.payload,
      item: {
        ...next.payload.item,
        content: [
          ...next.payload.item.content,
          { type: "local_image", path: "fruit.png" },
          {
            type: "text",
            text: "all of them.",
            text_elements: [{ byte_range: { start: 0, end: 12 }, placeholder: "[Paste]" }],
          },
        ],
      },
    },
  });
  assert.deepEqual(
    (await read()).map(({ text, saidAt, project, answering, answeringAt }) => [
      text,
      saidAt,
      project,
      answering,
      answeringAt,
    ]),
    [
      ["Leave the plum trees.", prompt.timestamp, "orchard", undefined, undefined],
      ["Yes, all of them.", next.timestamp, "orchard", "Even the seedlings?", at],
    ],
  );
});

test("identity follows item ids across rereads, resume and forks", async (t) => {
  const { write, read, day, path } = await rollout(t);
  await write(heading(), turn(), prompt);
  const ids = async () => (await read()).map((m) => m.id);
  const first = "codex-01a2c60d-0f48-7ab0-9dbc-eb857e729420";
  assert.deepEqual(await ids(), [first]);
  assert.deepEqual(await ids(), [first]);
  await appendFile(path, jsonl(heading(), turn(), prompt, item("again", "Leave the plum trees.")));
  await writeFile(
    join(day, "rollout-fork.jsonl"),
    jsonl(
      heading({
        id: "fork",
        session_id: "fork",
        forked_from_id: meta.payload.id,
        history_base: { thread_id: meta.payload.id },
      }),
      turn(),
      item("forked", "Keep them.", "2026-12-30T08:26:00.000Z", "fork"),
    ),
  );
  assert.deepEqual(await ids(), [first, "codex-again", "codex-forked"]);
});

test("legacy 0.145.0 events keep their ids and paired prompts use the item once", async (t) => {
  const { write, read } = await rollout(t);
  const old = {
    type: "event_msg",
    timestamp: prompt.timestamp,
    payload: { type: "user_message", message: "Leave the plum trees." },
  };
  await write(heading({ cli_version: "0.145.0" }), old);
  assert.deepEqual(
    (await read()).map((m) => [m.text, m.id]),
    [[old.payload.message, "codex-b157e21ee9d47f9e7d36e66dcad49b06"]],
  );
  await write(
    heading({ cli_version: "0.145.0" }),
    {
      type: "response_item",
      timestamp: start.timestamp,
      payload: {
        type: "message",
        role: "assistant",
        content: [
          { type: "output_text", text: "There are three." },
          { type: "output_text", text: "Which ones?" },
        ],
      },
    },
    old,
  );
  assert.equal((await read())[0]?.answering, "There are three.\nWhich ones?");
  for (const pair of [
    [old, prompt],
    [prompt, old],
  ]) {
    await write(heading(), turn(), ...pair);
    assert.deepEqual(
      (await read()).map((m) => m.id),
      ["codex-" + prompt.payload.item.id],
    );
  }
});

test("sources distinguish terminal, editor, exec, subagents and automated turns", async (t) => {
  const { write, read, path } = await rollout(t);
  await write(meta, start, prompt);
  assert.deepEqual(await read(), []);
  for (const changes of [
    { source: { subagent: "review" } },
    { thread_source: "subagent" },
    { originator: "codex_exec" },
  ]) {
    await write(heading(changes), turn(), prompt);
    assert.deepEqual(await read(), []);
  }
  for (const [source, originator] of [
    ["cli", "codex-tui"],
    ["vscode", "codex-tui"],
    ["vscode", "codex_cli_rs"],
  ]) {
    await write(
      heading({ source, originator }),
      turn("automation"),
      item("auto", "Automated."),
      turn("exec"),
      item("exec", "Batch."),
      turn(),
      prompt,
    );
    assert.deepEqual(
      (await read()).map((m) => m.text),
      ["Leave the plum trees."],
    );
    assert.deepEqual(await read(true), []);
  }
  await write(heading({ source: "vscode", originator: "codex_vscode" }), turn(), prompt);
  assert.equal((await read(true)).length, 1);
  const prefix = jsonl(heading(), turn("automation"), { padding: " ".repeat(70000) });
  await writeFile(path, prefix + jsonl(prompt));
  assert.deepEqual(await messagesAfter(path, Buffer.byteLength(prefix)), []);
});

test("replies collect completed agent messages in order only since the previous prompt", async (t) => {
  const { write, read } = await rollout(t);
  const at = "2026-12-30T08:24:50.000Z";
  await write(
    heading(),
    turn(),
    prompt,
    answer("I counted three.", "2026-12-30T08:24:43.000Z"),
    answer("Keep all three?", at),
    {
      type: "event_msg",
      timestamp: at,
      payload: { type: "agent_message", message: "Keep all three?" },
    },
    turn(),
    item("second", "Yes."),
    item("third", "Wait.", "2026-12-30T08:25:01.000Z"),
  );
  assert.deepEqual(
    (await read()).map((m) => [m.text, m.answering, m.answeringAt]),
    [
      ["Leave the plum trees.", undefined, undefined],
      ["Yes.", "I counted three.\nKeep all three?", at],
      ["Wait.", undefined, undefined],
    ],
  );
});

const older = (message: string, type = "user_message") => ({
  type: "event_msg",
  timestamp: prompt.timestamp,
  payload: { type, message },
});

test("steering a goal and submitting a queued prompt both count", async (t) => {
  const { write, read } = await rollout(t);
  await write(heading(), turn("goal"), prompt, turn("queue"), item("more", "Keep the pears too."));
  assert.deepEqual(
    (await read()).map((m) => m.text),
    ["Leave the plum trees.", "Keep the pears too."],
  );
});

test("side chats saved by the terminal contain typed messages", async (t) => {
  const { write, read } = await rollout(t);
  await write(heading({ thread_source: "tui_side_chat" }), turn(), prompt);
  assert.deepEqual(
    (await read()).map((m) => m.text),
    ["Leave the plum trees."],
  );
  assert.deepEqual(await read(true), []);
});

test("consecutive older prompts still answer the same question", async (t) => {
  const { write, read } = await rollout(t);
  await write(
    heading(),
    turn(),
    { ...older("Check the pears."), timestamp: start.timestamp },
    older("Prune them?", "agent_message"),
    { ...older("Yes."), timestamp: "2026-12-30T08:25:00.000Z" },
    { ...older("And the plums."), timestamp: "2026-12-30T08:25:01.000Z" },
  );
  assert.deepEqual(
    (await read()).map((m) => [m.text, m.answering]),
    [
      ["Check the pears.", undefined],
      ["Yes.", "Prune them?"],
      ["And the plums.", "Prune them?"],
    ],
  );
});

test("copied fork answers remain available to the first own prompt", async (t) => {
  const { write, read } = await rollout(t);
  await write(
    heading({ forked_from_id: "parent" }),
    { ...start, payload: { type: "task_started", started_at: 1 } },
    older("Check the trees."),
    older("Shall I prune?", "agent_message"),
    turn(),
    older("Yes, prune."),
  );
  assert.deepEqual(
    (await read()).map((m) => [m.text, m.answering]),
    [["Yes, prune.", "Shall I prune?"]],
  );
});

test("automated turns contribute assistant context but no prompt", async (t) => {
  const { write, read } = await rollout(t);
  await write(
    heading(),
    turn(),
    prompt,
    answer("Three trees.", prompt.timestamp),
    turn("automation"),
    item("auto", "Inspect."),
    answer("Prune them?", "2026-12-30T08:24:58.000Z"),
    turn(),
    item("yes", "Yes."),
  );
  assert.deepEqual(
    (await read()).map((m) => [m.text, m.answering]),
    [
      ["Leave the plum trees.", undefined],
      ["Yes.", "Three trees.\nPrune them?"],
    ],
  );
});

test("incremental reads count a mixed pair at its first row", async (t) => {
  const { write, path, read } = await rollout(t);
  await write(heading(), turn(), older("Prune?", "agent_message"), older("Leave the plum trees."));
  const first = await messagesFrom(path, 0);
  assert.deepEqual(
    first.messages.map((m) => m.id),
    ["codex-b157e21ee9d47f9e7d36e66dcad49b06"],
  );
  await appendFile(path, jsonl(prompt));
  const second = await messagesFrom(path, first.end);
  assert.deepEqual(second.messages, []);
  assert.ok(second.end > first.end);
  assert.deepEqual(
    (await read()).map((m) => [m.id, m.answering]),
    [["codex-" + prompt.payload.item.id, "Prune?"]],
  );
});

test("disabled intervals leave only allowed replies in both formats", async (t) => {
  const { write, day } = await rollout(t);
  const off = "2026-12-30T08:24:40.000Z";
  const on = "2026-12-30T08:25:00.000Z";
  for (const current of [false, true]) {
    await write(
      heading(),
      turn(),
      current ? prompt : older("Look."),
      current ? answer("Prune?", prompt.timestamp) : older("Prune?", "agent_message"),
      turn(),
      current ? item("hidden", "Private.", off) : { ...older("Private."), timestamp: off },
      current ? answer("Hidden.", off) : { ...older("Hidden.", "agent_message"), timestamp: off },
      turn(),
      current ? item("yes", "Yes.", on) : { ...older("Yes."), timestamp: on },
    );
    const messages = await messagesIn([day], {
      allows: (session, at) =>
        session === meta.payload.id && (at < Date.parse(off) || at >= Date.parse(on)),
    });
    assert.equal(messages.length, 2);
    assert.equal(messages[1]?.answering, "Prune?");
    assert.equal(messages[1]?.answeringAt, prompt.timestamp);
  }
});

test("migrated numbered items are local to a session and match saved older ids", async (t) => {
  const { day, write, read } = await rollout(t);
  await write(heading(), turn(), older("Leave the plum trees."));
  const saved = (await read())[0]!.id;
  await write(heading(), turn(), item("item-1", "Leave the plum trees.", prompt.timestamp));
  await writeFile(
    join(day, "rollout-other.jsonl"),
    jsonl(
      heading({ id: "other", session_id: "other" }),
      turn(),
      item("item-1", "Keep the pears.", undefined, "other"),
    ),
  );
  assert.deepEqual(
    (await read()).map((m) => m.id),
    [`codex-${meta.payload.id}-item-1`, "codex-other-item-1"],
  );
  const remaining = await messagesIn([day], { hasLegacy: async (id) => id === saved });
  assert.deepEqual(
    remaining.map((m) => m.text),
    ["Keep the pears."],
  );
});

test("copied prompts separate completed answers in a rewritten fork", async (t) => {
  const { write, read } = await rollout(t);
  const copied = { ...start, payload: { type: "task_started", started_at: 1 } };
  await write(
    heading({ forked_from_id: "parent" }),
    copied,
    item("item-1", "One."),
    answer("Answer one.", prompt.timestamp),
    copied,
    item("item-3", "Two."),
    answer("Answer two.", prompt.timestamp),
    turn(),
    item("own", "Yes."),
  );
  assert.deepEqual(
    (await read()).map((m) => [m.text, m.answering]),
    [["Yes.", "Answer two."]],
  );
});

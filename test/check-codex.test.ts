import assert from "node:assert/strict";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { home } from "./helpers/setup.ts";

test("unknown Codex versions surface in setup --check only for recent logs with turns", async (t) => {
  const h = await home(t, false);
  const day = join(h.root, ".codex", "sessions", "2026", "12", "30");
  await mkdir(day, { recursive: true });
  h.setup("made-up-value\nnow\n2.5\n");
  const turn = { type: "task_started", turn_attribution: { turn_trigger: "user" } };
  const unknown = { type: "future_prompt", message: "Private pears." };
  async function log(version: string, ...events: object[]) {
    const path = join(day, `rollout-${version}.jsonl`);
    const rows = [
      { type: "session_meta", payload: { id: version, source: "cli", cli_version: version } },
      ...events.map((payload) => ({ type: "event_msg", payload })),
    ];
    await writeFile(path, rows.map((row) => JSON.stringify(row) + "\n").join(""));
    return path;
  }
  const old = await log("0.200.0", turn, unknown);
  const yesterday = new Date(Date.now() - 25 * 3600000);
  await utimes(old, yesterday, yesterday);
  await log("0.201.0", unknown);
  await log("0.145.0", turn, { type: "user_message", message: "Keep them." });
  await log("0.177.3", turn, {
    type: "item_completed",
    item: { type: "UserMessage", id: "p", content: [{ type: "image", image_url: "data:" }] },
  });
  assert.doesNotMatch(h.setup("", 0, true), /does not understand/);
  await log("0.202.0", turn, { type: "item_completed", item: { type: "AgentMessage" } }, unknown);
  const check = h.setup("", 1, true);
  assert.match(check, /GroveMemory does not understand Codex 0\.202\.0\./);
  assert.doesNotMatch(check, /Private pears/);
});

test("subagent turns without user items do not fail the setup check", async (t) => {
  const h = await home(t, false);
  const day = join(h.root, ".codex", "sessions", "2026", "12", "30");
  await mkdir(day, { recursive: true });
  h.setup("made-up-value\nnow\n2.5\n");
  const rows = [
    {
      type: "session_meta",
      payload: { id: "child", source: "cli", thread_source: "subagent", cli_version: "0.177.3" },
    },
    { type: "event_msg", payload: { type: "task_started" } },
    {
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: { type: "AgentMessage", content: [{ type: "Text", text: "Done." }] },
      },
    },
  ];
  await writeFile(
    join(day, "rollout-child.jsonl"),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
  assert.doesNotMatch(h.setup("", 0, true), /does not understand/);
});

test("goal and shell turns alone need no user message in setup", async (t) => {
  const h = await home(t, false);
  const day = join(h.root, ".codex", "sessions", "2026", "12", "30");
  await mkdir(day, { recursive: true });
  h.setup("made-up-value\nnow\n2.5\n");
  for (const id of ["goal", "shell"]) {
    const rows = [
      { type: "session_meta", payload: { id, source: "cli", cli_version: "0.177.3" } },
      {
        type: "event_msg",
        payload: {
          type: "task_started",
          turn_attribution: id === "goal" ? { turn_trigger: id } : undefined,
        },
      },
      { type: "turn_context", payload: {} },
      {
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: { type: "AgentMessage", content: [{ type: "Text", text: "Done." }] },
        },
      },
    ];
    await writeFile(
      join(day, `rollout-${id}.jsonl`),
      rows.map((row) => JSON.stringify(row) + "\n").join(""),
    );
  }
  assert.doesNotMatch(h.setup("", 0, true), /does not understand/);
});

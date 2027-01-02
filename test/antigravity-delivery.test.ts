import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { switches } from "../src/connect.ts";
import { openRecord } from "../src/open.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

test("Antigravity delivers decisions and news once, isolates subagents, and carries the cursor into forks", async (t) => {
  const h = await home(t);
  const folder = join(h.root, ".gemini/antigravity-cli");
  const brain = join(folder, "brain");
  await mkdir(brain, { recursive: true });
  h.cli(["setup", "--search-only"]);
  const hooks = JSON.parse(
    await readFile(join(h.root, ".gemini/config/hooks.json"), "utf8"),
  ).grovememory;
  await writeFile(h.config, JSON.stringify({ autoConnect: false }));
  const memory = openRecord(h.env, testRedactor());
  for (const { receivedAt: _, ...item } of [
    ...said("green", 1, { text: "Use green roofs", applies: "everywhere" }),
    ...said("grant", 2, { text: "Inspect gates", permission: { all: false, sensitive: false } }),
  ])
    await memory.add(item);
  await memory.finishChanges();
  const hook = (conversationId: string, event = "SessionStart", extra = {}) => {
    const output = execFileSync("/bin/sh", ["-c", hooks[event][0].command], {
      input: JSON.stringify({
        hookEventName: event,
        conversationId,
        rootConversationId: conversationId,
        transcriptPath: join(brain, conversationId, ".system_generated/logs/transcript.jsonl"),
        cwd: h.root,
        ...extra,
      }),
      env: h.env,
      encoding: "utf8",
    });
    if (!output) return "";
    const { injectSteps } = JSON.parse(output);
    assert.equal(injectSteps.length, 1);
    return injectSteps[0].systemMessage.systemMessage;
  };
  const call = (id: string, invocationNum: number, extra = {}) =>
    hook(id, "PreInvocation", { invocationNum, lastUserInput: "Choose a roof", ...extra });
  assert.equal(hook("a"), "");
  Object.assign(h.env, { ANTIGRAVITY_CONVERSATION_ID: "a", ANTIGRAVITY_ROOT_CONVERSATION_ID: "a" });
  assert.match(h.cli(["connect", "on"]), /what_holds/);
  const start = hook("a");
  assert.match(start, /Use green roofs/);
  assert.match(start, /Inspect gates/);
  assert.equal(call("a", 1), "");
  h.cli(["connect", "on", "b", "helper"]);
  const other = hook("b", "SessionStart", { rootConversationId: undefined });
  assert.match(other, /Use green roofs/);
  assert.doesNotMatch(other, /Inspect gates/);
  Object.assign(h.env, { ANTIGRAVITY_CONVERSATION_ID: "helper" });
  assert.doesNotMatch(h.cli(["session", "what_holds"]), /Inspect gates/);
  Object.assign(h.env, { ANTIGRAVITY_CONVERSATION_ID: "a" });
  const project = join(h.logs, "orchard");
  await mkdir(project, { recursive: true });
  const news = (uuid: string, content: string) =>
    appendFile(
      join(project, "trees.jsonl"),
      JSON.stringify({
        uuid,
        sessionId: "trees",
        type: "user",
        timestamp: new Date(Date.now() + 5000).toISOString(),
        origin: { kind: "human" },
        message: { role: "user", content },
      }) + "\n",
    );
  await news("roof", "Make the roof steep");
  assert.equal(hook("helper", "SessionStart", { rootConversationId: "a" }), "");
  assert.equal(call("helper", 1, { rootConversationId: "a" }), "");
  assert.match(call("a", 2), /Make the roof steep/);
  assert.equal(call("a", 3), "");
  const databases = join(folder, "conversations");
  await mkdir(databases);
  {
    using db = new DatabaseSync(join(databases, "fork.db"));
    db.exec(
      "CREATE TABLE parent_references (parent_conversation_id TEXT); INSERT INTO parent_references VALUES ('a')",
    );
  }
  await news("wall", "Use slate walls");
  const fork = hook("fork");
  assert.doesNotMatch(fork, /Make the roof steep|Use green roofs/);
  assert.match(fork, /Use slate walls/);
  assert.equal(call("fork", 1), "");
  assert.match(call("a", 4), /Use slate walls/);
  const compact = hook("a", "SessionStart", { source: "compact" });
  assert.match(compact, /Use green roofs/);
  assert.doesNotMatch(compact, /Use slate walls|Make the roof steep/);
  assert.equal(call("a", 5), "");
  const control = await switches(h.settings);
  await control.apply([{ id: "a", revision: "1", on: false }], 1);
  await news("floor", "Choose pine floors");
  assert.equal(call("a", 6), "");
  await control.apply([{ id: "a", revision: "2", on: true }], 2);
  const off = join(h.settings, "off");
  await writeFile(off, "");
  assert.equal(call("a", 7), "");
  await rm(off);
  h.cli(["connect", "off"]);
  assert.equal(call("a", 8), "");
  h.cli(["connect", "on"]);
  assert.match(call("a", 9), /Choose pine floors/);
  const logs = join(brain, "garden", ".system_generated/logs");
  await mkdir(logs, { recursive: true });
  const transcript = join(logs, "transcript_full.jsonl");
  const history = join(folder, "history.jsonl");
  for (const [step_index, display] of ["Choose mint", "Add thyme"].entries()) {
    await appendFile(
      transcript,
      JSON.stringify({
        step_index,
        type: "USER_INPUT",
        source: "USER_EXPLICIT",
        content: "<USER_REQUEST>" + display + "</USER_REQUEST>",
        created_at: new Date(Date.now() + 5000).toISOString(),
      }) + "\n",
    );
    assert.equal(call("a", 10 + 3 * step_index), "");
    await appendFile(history, JSON.stringify({ conversationId: "garden", display }) + "\n");
    assert.match(call("a", 11 + 3 * step_index), new RegExp(display));
    assert.equal(call("a", 12 + 3 * step_index), "");
  }
});

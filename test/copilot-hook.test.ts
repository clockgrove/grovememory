import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect } from "../src/connect.ts";
import { openRecord } from "../src/open.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("Copilot defers decisions to the first prompt and gets news once per prompt or tool, only when connected", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "copilot-events-"));
  t.after(() => rm(home, { recursive: true }));
  const logs = join(home, "logs");
  await mkdir(logs);
  const state = join(home, "session-state");
  await mkdir(state);
  const settings = join(home, "settings");
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: join(home, "record"),
    GROVEMEMORY_USAGE_DIR: join(home, "usage"),
  };
  for (const { receivedAt: _, ...item } of said("green", 1, { applies: "everywhere" }))
    await openRecord(env, testRedactor()).add(item);
  const run = (event: string, agentId?: string) =>
    execFileSync(process.execPath, ["src/grovememory.ts", "hook", logs, state], {
      env: { ...env, GROVEMEMORY_COPILOT_EVENT: event },
      input: JSON.stringify({
        sessionId: "orchard",
        cwd: home,
        timestamp: Date.now(),
        agentId,
        ...(event === "preCompact" && { trigger: "auto" }),
        ...(event === "userPromptSubmitted"
          ? { prompt: "Which color?" }
          : event === "postToolUse"
            ? { toolName: "bash", toolArgs: "{}" }
            : {}),
      }),
      encoding: "utf8",
    });
  const expectContext = (event: string, expected: RegExp) => {
    const output = JSON.parse(run(event));
    assert.match(output.additionalContext, expected);
    assert.doesNotMatch(output.additionalContext, /Already known/);
    assert.deepEqual(output, { additionalContext: output.additionalContext });
    return output.additionalContext;
  };
  const typed = (uuid: string, content: string) =>
    appendFile(
      join(logs, "shed.jsonl"),
      JSON.stringify({
        sessionId: "shed",
        uuid,
        timestamp: new Date(Date.now() + 1000).toISOString(),
        type: "user",
        origin: { kind: "human" },
        message: { content },
      }) + "\n",
    );
  await typed("old", "Already known.");
  for (const event of ["sessionStart", "userPromptSubmitted", "postToolUse"])
    assert.equal(run(event), "");
  await connect(settings, "orchard", true);
  assert.equal(run("postToolUse"), "");
  assert.equal(run("sessionStart"), "");
  await typed("first", "Use mint.");
  expectContext("userPromptSubmitted", /\[green\][\s\S]*Use mint\./);
  assert.equal(run("sessionStart"), "");
  assert.doesNotMatch(expectContext("userPromptSubmitted", /\[green\]/), /Use mint/);
  assert.equal(run("postToolUse"), "");
  await typed("second", "Paint the fence.");
  assert.equal(run("postToolUse", "helper"), "");
  expectContext("postToolUse", /Paint the fence\./);
  assert.equal(run("userPromptSubmitted"), "");
  const { events } = await new Usage(new LocalFolder(env.GROVEMEMORY_USAGE_DIR), "hook").events();
  const health = events.filter((e) => e.kind === "health");
  assert.equal(health.length, 5);
  assert.ok(health.at(-1)!.batchMs! > 0);

  const turn = (id: string, content: string) =>
    JSON.stringify({
      type: "user.message",
      id,
      timestamp: new Date(Date.now() + 1000).toISOString(),
      data: { content, clientTurnId: id, parentAgentTaskId: "task" },
    }) + "\n";
  const log = async (sessionId: string, rows: string) => {
    const dir = join(state, sessionId);
    await mkdir(dir);
    await appendFile(
      join(dir, "events.jsonl"),
      JSON.stringify({ type: "session.start", data: { sessionId, context: { cwd: home } } }) +
        "\n" +
        rows,
    );
  };
  const own = turn("pears", "Keep the pear trees.");
  await log("orchard", own);
  assert.equal(run("userPromptSubmitted"), "");
  await log("fork", own + turn("apples", "Plant apple trees."));
  assert.doesNotMatch(expectContext("postToolUse", /Plant apple trees/), /Keep the pear trees/);
  assert.equal(run("preCompact"), "");
  await typed("third", "Use cedar.");
  assert.doesNotMatch(
    expectContext("postToolUse", /\[green\][\s\S]*Use cedar/),
    /Plant apple trees/,
  );
  assert.equal(run("postToolUse"), "");
  assert.equal(run("userPromptSubmitted"), "");

  // A start hook can finish after the prompt has already received context.
  assert.equal(run("sessionStart"), "");
  await typed("fourth", "Leave the gate open.");
  assert.doesNotMatch(expectContext("postToolUse", /Leave the gate open/), /Use cedar/);
  assert.equal(run("postToolUse"), "");

  assert.equal(run("preCompact"), "");
  assert.doesNotMatch(expectContext("userPromptSubmitted", /\[green\]/), /Plant apple trees/);
  assert.equal(run("userPromptSubmitted"), "");
});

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
    execFileSync(process.execPath, ["src/grovememory.ts", "hook", logs], {
      env: { ...env, GROVEMEMORY_COPILOT_EVENT: event },
      input: JSON.stringify({
        sessionId: "orchard",
        cwd: home,
        timestamp: Date.now(),
        agentId,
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
  assert.equal(run("sessionStart"), "");
  assert.equal(run("postToolUse"), "");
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
});

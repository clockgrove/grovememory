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

test("Codex starts with decisions and gets news once per prompt or tool, only when connected", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codex-events-"));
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
  const input = {
    session_id: "orchard",
    transcript_path: join(logs, "rollout-orchard.jsonl"),
    cwd: home,
  };
  const run = (hook_event_name: string) => {
    const fields =
      hook_event_name === "SessionStart"
        ? { source: "startup" }
        : {
            turn_id: "turn",
            ...(hook_event_name === "UserPromptSubmit"
              ? { prompt: "Which color?" }
              : {
                  tool_name: "Bash",
                  tool_input: { command: "pwd" },
                  tool_response: {},
                  tool_use_id: "tool",
                }),
          };
    return execFileSync(process.execPath, ["src/grovememory.ts", "hook", logs], {
      env,
      input: JSON.stringify({ ...input, hook_event_name, ...fields }),
      encoding: "utf8",
    });
  };
  const expectContext = (event: string, expected: RegExp) => {
    const output = JSON.parse(run(event));
    const additionalContext = output.hookSpecificOutput.additionalContext;
    assert.match(additionalContext, expected);
    assert.deepEqual(output, { hookSpecificOutput: { hookEventName: event, additionalContext } });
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
  for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse"])
    assert.equal(run(event), "");
  await connect(settings, "orchard", true);
  expectContext("SessionStart", /\[green\]/);
  await typed("first", "Use mint.");
  expectContext("UserPromptSubmit", /Use mint\./);
  assert.equal(run("PostToolUse"), "");
  await typed("second", "Paint the fence.");
  expectContext("PostToolUse", /Paint the fence\./);
  assert.equal(run("UserPromptSubmit"), "");
  const { events } = await new Usage(new LocalFolder(env.GROVEMEMORY_USAGE_DIR), "hook").events();
  const health = events.filter((e) => e.kind === "health");
  assert.equal(health.length, 3);
  assert.ok(health.at(-1)!.batchMs! > 0);
});

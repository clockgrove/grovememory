import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { alreadyHandled } from "../src/claude-hooks.ts";

test("plugin 1 routes all three events to the plugin hook", () => {
  const { hooks } = JSON.parse(readFileSync("hooks/hooks.json", "utf8"));
  assert.deepEqual(Object.keys(hooks).sort(), [
    "PostToolBatch",
    "SessionStart",
    "UserPromptSubmit",
  ]);
  for (const groups of Object.values(hooks)) {
    assert.deepEqual(groups, [
      {
        hooks: [
          {
            type: "command",
            command: 'node "${CLAUDE_PLUGIN_ROOT}/src/claude-hooks.ts"',
            timeout: 15,
          },
        ],
      },
    ]);
  }
});

function registration(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "plugin home-"));
  const env = process.env;
  process.env = { ...env, HOME: home, CLAUDE_CONFIG_DIR: home, CLAUDE_PROJECT_DIR: home };
  t.after(() => {
    process.env = env;
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, "tree"));
  symlinkSync(resolve("src"), join(home, "tree", "src"), "dir");
  return (command: string) => {
    const hooks = [{ type: "command", command }];
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ hooks: { SessionStart: [{ matcher: "startup", hooks }] } }),
    );
  };
}

const start = { session_id: "orchard", hook_event_name: "SessionStart", source: "startup" };

test("plugin 7 recognizes manual Node hooks with home paths and options", (t) => {
  const register = registration(t);
  for (const command of [
    "node ~/tree/src/hook.ts",
    'node "$HOME/tree/src/hook.ts"',
    'node "${HOME}/tree/src/hook.ts"',
    `node --no-warnings "${resolve("src/hook.ts")}"`,
    "node --import ./init.js --no-warnings -- ~/tree/src/hook.ts",
  ]) {
    register(command);
    for (const includeManaged of [true, false])
      assert.equal(alreadyHandled(start, includeManaged), true, command);
  }
});

test("plugin 7 defers only for matching events, sources and eligible commands", (t) => {
  const register = registration(t);
  register("GROVEMEMORY_MANAGED=1 grovememory hook");
  assert.equal(alreadyHandled(start, true), true);
  assert.equal(alreadyHandled(start, false), false);
  assert.equal(alreadyHandled({ ...start, source: "compact" }, true), false);
  assert.equal(alreadyHandled({ ...start, hook_event_name: "UserPromptSubmit" }, true), false);
  for (const command of [
    "node '$HOME/tree/src/hook.ts'",
    'node "~/tree/src/hook.ts"',
    "node script.js ~/tree/src/hook.ts",
    "node --eval ~/tree/src/hook.ts",
    "node ~/other/src/hook.ts",
  ]) {
    register(command);
    assert.equal(alreadyHandled(start, true), false, command);
  }
});

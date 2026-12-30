import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { home } from "./helpers/setup.ts";

test("setup detects Codex alone, checks both after Claude joins and removes only its own hooks", async (t) => {
  const h = await home(t, false);
  const codex = join(h.root, "custom-home");
  Object.assign(h.env, { CODEX_HOME: codex });
  await mkdir(codex);
  await writeFile(join(h.root, "codex"), '#!/bin/sh\ntest "$1" = "--version"\n', { mode: 0o700 });
  const file = join(codex, "hooks.json");
  const original = {
    hooks: {
      PostToolUse: [{ matcher: "Shell", hooks: [{ type: "command", command: "echo keep" }] }],
    },
  };
  await writeFile(file, JSON.stringify(original));
  const read = () => readFile(file, "utf8").then(JSON.parse);
  assert.match(h.setup("made-up-value\nnow\n2.5\n"), /trust .*Codex/);
  assert.ok(!existsSync(h.hooks));
  assert.ok(existsSync(join(codex, "sessions")));
  const first = await read();
  assert.deepEqual(Object.keys(first.hooks).sort(), [
    "PostToolUse",
    "SessionStart",
    "UserPromptSubmit",
  ]);
  type Group = { hooks: { command: string; additionalContextLimit?: number }[] };
  for (const groups of Object.values(first.hooks) as Group[][]) {
    const { command, additionalContextLimit } = groups.at(-1)!.hooks[0]!;
    assert.equal(additionalContextLimit, 0);
    assert.match(command, / hook .*custom-home\/sessions/);
    assert.doesNotMatch(command, /\.claude/);
  }
  const unit = await readFile(h.unit, "utf8");
  assert.match(unit, /custom-home\/sessions/);
  assert.doesNotMatch(unit, /\.claude/);
  const check = h.setup("", 0, true);
  assert.match(check, /Claude .*not detected/);
  assert.match(check, /Codex hook OK/);
  Object.assign(h.env, { CODEX_SANDBOX_NETWORK_DISABLED: "1" });
  assert.match(h.setup("", 0, true), /Codex hook OK/);
  await chmod(h.settings, 0o500);
  assert.match(h.setup("", 1, true), /^Codex's sandbox .*outside the sandbox\.\n$/);
  await chmod(h.settings, 0o700);
  Object.assign(h.env, { CODEX_SANDBOX_NETWORK_DISABLED: "" });
  delete first.hooks.SessionStart[0].hooks[0].additionalContextLimit;
  await writeFile(file, JSON.stringify(first));
  assert.match(h.setup("", 1, true), /Codex hook is missing/);
  h.setup();
  assert.equal((await read()).hooks.SessionStart[0].hooks[0].additionalContextLimit, 0);
  await mkdir(h.logs, { recursive: true });
  assert.match(h.setup("", 1, true), /Claude hook is missing/);
  h.setup();
  const both = h.setup("", 0, true);
  assert.match(both, /Claude hook OK/);
  assert.match(both, /Codex hook OK/);
  const claude = await readFile(h.hooks, "utf8");
  assert.doesNotMatch(claude, /additionalContextLimit/);
  assert.match(claude, /custom-home\/sessions/);
  assert.match((await read()).hooks.UserPromptSubmit[0].hooks[0].command, /\.claude\/projects/);
  h.cli(["uninstall"]);
  assert.deepEqual(await read(), original);
  assert.deepEqual(JSON.parse(await readFile(h.hooks, "utf8")).hooks, {});
});

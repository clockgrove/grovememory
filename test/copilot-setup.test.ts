import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { home } from "./helpers/setup.ts";

test("Copilot alone gets user hooks and a feeder, with drift checked and unrelated hooks kept", async (t) => {
  const h = await home(t, false);
  const folder = join(h.root, "pilot");
  Object.assign(h.env, { COPILOT_HOME: folder });
  await writeFile(join(h.root, "copilot"), '#!/bin/sh\ntest "$1" = "--version"\n', { mode: 0o700 });
  const file = join(folder, "hooks", "grovememory.json");
  const read = () => readFile(file, "utf8").then(JSON.parse);
  assert.match(h.setup("made-up-value\nnow\n2.5\n"), /Copilot hook OK/);
  assert.ok(!existsSync(h.hooks));
  assert.ok(!existsSync(join(h.root, ".codex")));
  assert.ok(existsSync(join(folder, "session-state")));
  const unit = await readFile(h.unit, "utf8");
  assert.match(unit, /pilot\/session-state/);
  assert.match(unit, /COPILOT_HOME/);
  const config = await read();
  assert.equal(config.version, 1);
  assert.deepEqual(Object.keys(config.hooks).sort(), [
    "postToolUse",
    "preCompact",
    "sessionStart",
    "userPromptSubmitted",
  ]);
  for (const event of Object.keys(config.hooks)) {
    const [{ bash }] = config.hooks[event];
    assert.deepEqual(config.hooks[event], [{ type: "command", bash, timeoutSec: 15 }]);
    assert.ok(
      bash.startsWith("GROVEMEMORY_COPILOT_MANAGED=1 GROVEMEMORY_COPILOT_EVENT=" + event + " "),
    );
    assert.match(bash, / hook .*pilot\/session-state/);
  }
  const other = { type: "command", bash: "echo keep" };
  config.hooks.postToolUse.push(other);
  config.hooks.sessionStart[0].timeoutSec = 1;
  await writeFile(file, JSON.stringify(config));
  assert.match(h.setup("", 1, true), /Copilot hook is missing or invalid/);
  assert.deepEqual(await read(), config);
  await mkdir(h.logs, { recursive: true });
  h.setup();
  assert.match(h.setup("", 0, true), /Copilot hook OK/);
  assert.match((await read()).hooks.postToolUse.at(-1).bash, /\.claude\/projects/);
  h.cli(["uninstall"]);
  assert.deepEqual(await read(), { version: 1, hooks: { postToolUse: [other] } });
  await writeFile(file, "{}");
  h.setup();
  h.cli(["uninstall"]);
  assert.ok(!existsSync(join(folder, "hooks")));
});

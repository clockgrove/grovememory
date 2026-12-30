import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openRecord } from "../src/open.ts";
import { said } from "./helpers/items.ts";
import { TEST_KEY, testRedactor } from "./helpers/redactor.ts";

test("Copilot shell commands use the connected session and retain tool safeguards", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "copilot-shell-"));
  t.after(() => rm(home, { recursive: true }));
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    GROVEMEMORY_DIR: join(home, "record"),
    GROVEMEMORY_INDEX_DIR: "",
    GROVEMEMORY_CONFIG_DIR: join(home, "settings"),
  };
  const record = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("green", 1, { applies: "everywhere" }))
    await record.add(item);
  const run = (thread: string, ...args: string[]) =>
    spawnSync(process.execPath, ["src/grovememory.ts", ...args], {
      env: { ...env, COPILOT_AGENT_SESSION_ID: thread },
      encoding: "utf8",
    });
  const on = run("orchard", "connect", "on");
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stdout, /^orchard$/m);
  assert.match(on.stdout, /quit and resume it/);
  await writeFile(join(env.GROVEMEMORY_CONFIG_DIR, "key"), TEST_KEY.toString("hex"), {
    mode: 0o600,
  });
  assert.match(run("orchard", "session", "what_holds").stdout, /\[green\]/);
  const note = run(
    "orchard",
    "session",
    "add_note",
    JSON.stringify({ text: "The gate sticks.", basis: "inferred", session: "other" }),
  );
  assert.equal(note.status, 1);
  assert.match(note.stderr, /No key for the hosted models/);
  assert.equal(
    (await record.items()).find((item) => item.kind === "note"),
    undefined,
  );
  // The Worker test saves and finds a note. No model downloads in unit tests.
  const search = run("orchard", "session", "search_memory", '{"query":"gate"}');
  assert.match(search.stderr, /this server has no search index/);
  const refused = run("other", "session", "what_holds");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /connect on in GitHub Copilot CLI/);
  // An agent that was open during the uninstall still runs the hook.
  await writeFile(join(env.GROVEMEMORY_CONFIG_DIR, "uninstalled"), "");
  const hook = run("orchard", "hook");
  assert.deepEqual([hook.status, hook.stdout, hook.stderr], [0, "", ""]);
  assert.equal(run("orchard", "connect", "off").status, 0);
  assert.equal(run("orchard", "session", "what_holds").status, 1);
});

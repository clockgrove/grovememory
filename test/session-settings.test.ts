import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openRecord } from "../src/open.ts";
import { openServer } from "../src/sync.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "tool settings' $HOME-"));
  t.after(() => rm(root, { recursive: true }));
  const settings = join(root, "settings");
  const session = "connected-example";
  const env = { PATH: process.env.PATH, CLAUDE_CODE_SESSION_ID: session };
  const options = { env: { ...env, GROVEMEMORY_CONFIG_DIR: settings }, encoding: "utf8" } as const;
  const help = execFileSync(process.execPath, ["src/connect.ts", "on"], options);
  const run = (command: string, extra = {}) => {
    const { status, stdout, stderr } = spawnSync("sh", ["-c", command], {
      cwd: root,
      env: { ...env, ...extra },
      encoding: "utf8",
    });
    return { status, stdout, stderr };
  };
  return { root, settings, session, options, help, run };
}

function commands(help: string) {
  const lines = help.split("\n").filter((line) => line.includes("session.ts"));
  assert.deepEqual(
    lines.map((line) => /session\.ts' (\w+)/.exec(line)?.[1]),
    [
      "what_holds",
      "search_memory",
      "past_find",
      "past_grep",
      "past_read",
      "past_typed",
      "add_note",
    ],
  );
  return lines as [string, ...string[]];
}

test("printed commands from the hook and connect work only for a connected session", async (t) => {
  const { root, settings, session, options, help, run } = await setup(t);
  const record = join(root, "record");
  await writeFile(join(settings, "record-dir"), record + "\n");
  const memory = openRecord({ GROVEMEMORY_DIR: record }, testRedactor());
  for (const { receivedAt: _, ...item } of said("green", 1, { applies: "everywhere" }))
    await memory.add(item);
  await memory.finishChanges();
  const logs = join(root, "logs");
  await mkdir(logs);
  await writeFile(join(logs, session + ".jsonl"), "{}\n");
  const hook = execFileSync(process.execPath, ["src/hook.ts", logs], {
    ...options,
    input: JSON.stringify({
      session_id: session,
      hook_event_name: "SessionStart",
      source: "startup",
      cwd: root,
    }),
  });
  const lines = commands(JSON.parse(hook).hookSpecificOutput.additionalContext);
  assert.deepEqual(lines, commands(help));
  for (const line of lines) {
    assert.ok(!line.includes(session));
    const elsewhere = run(line, { CLAUDE_CODE_SESSION_ID: "elsewhere" });
    assert.equal(elsewhere.status, 1);
    assert.equal(elsewhere.stdout, "");
    assert.match(elsewhere.stderr, /not connected to GroveMemory/);
  }
  const held = run(lines[0]);
  assert.equal(held.status, 0, held.stderr);
  assert.match(held.stdout, /\[green\]/);
});

test("session routing reports missing settings and prefers an environment address", async (t) => {
  const { settings, help, run } = await setup(t);
  const [line] = commands(help);
  assert.deepEqual(run(line), {
    status: 1,
    stdout: "",
    stderr:
      "GroveMemory needs a server address (server) or a local record folder (record-dir) in settings.\n",
  });
  await writeFile(join(settings, "server"), "invalid");
  assert.deepEqual(run(line, { GROVEMEMORY_SERVER: "https://memory.invalid" }), {
    status: 1,
    stdout: "",
    stderr: "GroveMemory needs a readable, owner-only session-key in the settings folder.\n",
  });
});

test("feeder ignores a session server without an environment address", async (t) => {
  const { settings } = await setup(t);
  await writeFile(join(settings, "server"), "https://memory.invalid\n");
  assert.equal(openServer(settings, {}), undefined);
});

test("past-page rejects a relative record-dir before printing an address", async (t) => {
  const { root, settings, options } = await setup(t);
  await writeFile(join(settings, "record-dir"), "relative\n");
  const result = spawnSync(process.execPath, ["src/grovememory.ts", "past-page"], {
    ...options,
    env: { ...options.env, HOME: root },
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "Set the local record-dir to an absolute path.\n");
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openBriefs } from "../src/brief.ts";
import type { Models } from "../src/models.ts";
import { openRecord } from "../src/open.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "sessions-"));
  t.after(() => rm(root, { recursive: true }));
  const cwd = join(root, "shared");
  const settings = join(root, "settings");
  const logs = join(root, "logs");
  for (const dir of [cwd, settings, logs]) await mkdir(dir);
  const env = {
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: join(root, "record"),
    GROVEMEMORY_SERVER: "",
    GROVEMEMORY_INDEX_DIR: "",
    GROVEMEMORY_BRIEF_DIR: join(root, "briefs"),
  };
  function run(session: string, script: string, ...args: string[]) {
    const input = JSON.stringify({
      session_id: session,
      hook_event_name: "SessionStart",
      source: "startup",
      cwd,
    });
    const file = join(import.meta.dirname, "../src", script + ".ts");
    const { status, stdout, stderr } = spawnSync(process.execPath, [file, ...args], {
      cwd,
      encoding: "utf8",
      input,
      env: { ...process.env, ...env, CLAUDE_CODE_SESSION_ID: session },
    });
    return { status, stdout, stderr };
  }
  return { run, env, settings, cwd, logs };
}

test("same folder gives only the connected session guidance and local tools", async (t) => {
  const { run, env, logs, cwd, settings } = await setup(t);
  await writeFile(join(logs, "gate.jsonl"), "{}\n");
  const memory = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("green", 1, { applies: "everywhere" }))
    await memory.add(item);
  await memory.finishChanges();
  const on = run("gate", "connect", "on");
  assert.equal(on.status, 0);
  const help = JSON.parse(run("gate", "hook", logs).stdout).hookSpecificOutput.additionalContext;
  for (const name of ["what_holds", "search_memory", "add_note"]) {
    assert.ok(on.stdout.includes(name));
    assert.ok(help.includes(name));
  }
  assert.match(help, /\[green\]/);
  const held = run("gate", "session", "what_holds");
  assert.equal(held.status, 0);
  assert.match(held.stdout, /\[green\]/);
  const history = run("gate", "session", "statement_history", "green");
  assert.equal(history.status, 0, history.stderr);
  const cursor = /^Cursor: (.+)$/m.exec(history.stdout)?.[1];
  assert.ok(cursor);
  assert.deepEqual(
    history,
    run("gate", "session", "statement_history", JSON.stringify({ id: "green", cursor })),
  );
  const missing = run("gate", "session", "statement_history", "private-marker");
  assert.equal(missing.status, 1);
  assert.doesNotMatch(missing.stderr, /private-marker/);
  const example = `Example: GROVEMEMORY_CONFIG_DIR='${settings}' node '${join(import.meta.dirname, "../src/session.ts")}'`;
  assert.ok(missing.stderr.includes(example + " statement_history decision-id"));
  const extra = run("gate", "session", "what_holds", "{}", "{}");
  assert.equal(extra.status, 1);
  assert.equal(extra.stdout, "");
  assert.match(
    extra.stderr,
    /^Invalid JSON arguments. Give one quoted JSON object without extra arguments\./,
  );
  assert.ok(extra.stderr.includes(example + " what_holds --project kiln"));
  assert.match(extra.stderr, /--cursor/);
  assert.deepEqual(await readdir(cwd), []);
  const quiet = (id: string, why: RegExp) => {
    assert.deepEqual(run(id, "hook", logs), { status: 0, stdout: "", stderr: "" });
    for (const tool of ["what_holds", "search_memory", "add_note", ""]) {
      const { status, stdout, stderr } = run(id, "session", tool);
      assert.deepEqual({ status, stdout }, { status: 1, stdout: "" });
      assert.match(stderr, why);
    }
  };
  quiet("shed", /not connected to GroveMemory\. Run .*connect.* on in Claude Code/);
  await writeFile(join(settings, "off"), "");
  quiet("gate", /switched GroveMemory off/);
  await rm(join(settings, "off"));
  assert.equal(run("gate", "connect", "off").status, 0);
  quiet("gate", /not connected/);
});

test("private key is required and never echoed on failure", async (t) => {
  const { run, env, settings } = await setup(t);
  env.GROVEMEMORY_SERVER = "https://memory.invalid";
  const file = join(settings, "session-key");
  const secret = "invented-value";
  await writeFile(file, secret, { mode: 0o600 });
  const on = run("gate", "connect", "on");
  assert.equal(on.status, 0);
  assert.ok(!JSON.stringify(on).includes(secret));
  assert.deepEqual((await readdir(settings)).sort(), ["session-key", "sessions"]);
  assert.deepEqual(await readdir(join(settings, "sessions")), ["gate"]);
  assert.equal(await readFile(join(settings, "sessions/gate"), "utf8"), "on");
  if (process.platform !== "win32") {
    assert.equal((await stat(file)).mode & 0o077, 0);
    await chmod(file, 0o644);
  } else {
    await rm(file);
  }
  assert.deepEqual(run("gate", "session", "what_holds"), {
    status: 1,
    stdout: "",
    stderr: "GroveMemory needs a readable, owner-only session-key in the settings folder.\n",
  });
});

test("local brief pages resume from kept lines across commands", async (t) => {
  const { run, env } = await setup(t);
  const record = openRecord(env, testRedactor());
  for (const [n, id] of ["green", "blue"].entries())
    for (const { receivedAt: _, ...item } of said(id, n + 1, {
      applies: ["shed"],
      text: id + " long".repeat(4000),
    }))
      await record.add(item);
  await record.finishChanges();
  const line = "kept" + " short".repeat(2000);
  const models = {
    answer: async () => ({ lines: [{ decisions: [1], text: line }] }),
    choose: async () => ({ choice: "same" }),
  } as unknown as Models;
  await openBriefs(env, async () => models)?.of(await record.items(), "shed");
  assert.equal(run("gate", "connect", "on").status, 0);
  const ask = (args: string) => run("gate", "session", "what_holds", args);
  const first = ask('{"project":"shed","show":"brief"}');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /\[blue\]/);
  const next = /^NOT COMPLETE\. Next page: call again with (.*)$/m.exec(first.stdout)?.[1];
  assert.ok(next);
  const second = ask(next);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /\[green\]/);
  assert.ok((first.stdout + second.stdout).includes(line));
  await rm(env.GROVEMEMORY_BRIEF_DIR, { recursive: true });
  const changed = ask(next);
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /That brief is gone. Start again from page 1/);
});

test("tool refusals keep their recovery instructions", async (t) => {
  const { run } = await setup(t);
  assert.equal(run("gate", "connect", "on").status, 0);
  const refused = run("gate", "session", "search_memory", '{"query":"paint"}');
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /Read every page of what_holds instead\./);
});

test("examples use the connected settings and executable", async (t) => {
  const { run, env, settings } = await setup(t);
  assert.equal(run("marker", "connect", "on").status, 0);
  for (const [cli, command] of [
    ["", "node '" + join(import.meta.dirname, "../src/session.ts") + "'"],
    ["1", "grovememory session"],
  ] as const) {
    Object.assign(env, { GROVEMEMORY_CLI: cli });
    const sample =
      "Example: GROVEMEMORY_CONFIG_DIR='" + settings + "' " + command + " past_find blue gate";
    assert.ok(run("marker", "session", "past_find").stderr.includes(sample));
    assert.ok(run("marker", "session", "past_find", "--help").stdout.includes(sample));
  }
});

test("local decision refusals explain how to recover", async (t) => {
  const { run, env } = await setup(t);
  env.GROVEMEMORY_BRIEF_DIR = "";
  const memory = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of [...said("green", 1), ...said("grey", 2)])
    await memory.add(item);
  await memory.finishChanges();
  assert.equal(run("marker", "connect", "on").status, 0);
  function refusal(...args: string[]) {
    const result = run("marker", "session", ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /marker/);
    return result.stderr;
  }
  const ambiguous = refusal("statement_history", "gr");
  assert.match(ambiguous, /Call again with one of:/);
  assert.match(ambiguous, /green \(said /);
  assert.match(ambiguous, /grey \(said /);
  assert.match(
    refusal("statement_history", "green", "--cursor", "marker"),
    /Start again: call what_holds/,
  );
  assert.match(refusal("statement_history", "green", "--page", "2"), /Copy .next. whole/);
  assert.match(refusal("what_holds", "--show", "brief"), /Leave .show. out/);
});

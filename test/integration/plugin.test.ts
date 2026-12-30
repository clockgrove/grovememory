import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
function session(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "plugin test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const claude = join(home, ".claude");
  const settings = join(home, ".grovememory", "settings");
  mkdirSync(join(claude, "projects", "orchard"), { recursive: true });
  writeFileSync(join(claude, "projects", "orchard", "orchard.jsonl"), "");
  mkdirSync(settings, { recursive: true });
  symlinkSync(resolve("src/grovememory.ts"), join(home, "grovememory"));
  const env = {
    HOME: home,
    PATH: home + ":" + process.env.PATH,
    CLAUDE_CODE_SESSION_ID: "orchard",
    CLAUDE_PLUGIN_ROOT: resolve("."),
  };
  const hooks = json("hooks/hooks.json").hooks;
  const run = (command: string, event = "SessionStart", source?: string) =>
    execSync(command, {
      cwd: home,
      env,
      encoding: "utf8",
      input: JSON.stringify({ session_id: "orchard", hook_event_name: event, source }),
    });
  const plugin = (event = "SessionStart", source?: string) =>
    run(hooks[event][0].hooks[0].command, event, source);
  function setup() {
    writeFileSync(join(settings, "feeder.json"), '{"since":"all","limit":1}');
    run("grovememory connect on");
  }
  return { setup, run, plugin, hooks, claude, settings };
}

test("plugin 1 installs the three handlers, guides setup and gives tools only while connected", (t) => {
  const market = json(".claude-plugin/marketplace.json");
  assert.equal(market.plugins.length, 1);
  const { source, name } = market.plugins[0];
  assert.equal(source, "./");
  assert.equal(json(join(source, ".claude-plugin/plugin.json")).name, name);
  assert.equal(name, "grovememory");
  const { setup, run, plugin, hooks, settings } = session(t);
  assert.deepEqual(Object.keys(hooks).sort(), [
    "PostToolBatch",
    "SessionStart",
    "UserPromptSubmit",
  ]);
  for (const groups of Object.values(hooks)) assert.deepEqual(groups, hooks.SessionStart);
  assert.deepEqual(JSON.parse(plugin("SessionStart", "startup")), {
    systemMessage: "GroveMemory needs setup. Run /grovememory:grovememory-setup.",
  });
  assert.equal(plugin("UserPromptSubmit"), "");
  assert.equal(plugin("PostToolBatch"), "");
  setup();
  const message = JSON.parse(plugin("SessionStart", "startup")).hookSpecificOutput;
  assert.equal(message.hookEventName, "SessionStart");
  for (const tool of ["what_holds", "search_memory", "add_note"])
    assert.ok(message.additionalContext.includes("grovememory session " + tool));
  assert.ok(run("grovememory session what_holds").trim());
  writeFileSync(join(settings, "off"), "");
  assert.equal(plugin("SessionStart", "resume"), "");
  rmSync(join(settings, "off"));
  assert.match(plugin("UserPromptSubmit"), /GroveMemory tools/);
  run("grovememory connect off");
  assert.equal(plugin("SessionStart", "resume"), "");
});

test("plugin 7 yields to a manual or managed command in either order, including repeated compaction", (t) => {
  const { setup, plugin, run, claude } = session(t);
  setup();
  const managed = "GROVEMEMORY_MANAGED=1 grovememory hook";
  const manual = "grovememory hook --without-terminal";
  function register(...commands: string[]) {
    const hooks = commands.map((command) => ({ type: "command", command }));
    writeFileSync(
      join(claude, "settings.json"),
      JSON.stringify({ hooks: { SessionStart: [{ hooks }] } }),
    );
  }
  register(manual, managed);
  for (const source of ["startup", "compact", "compact"]) {
    const fire = (command: string) => run(command, "SessionStart", source);
    const outputs =
      source === "startup"
        ? [plugin("SessionStart", source), fire(managed), fire(manual)]
        : [fire(manual), fire(managed), plugin("SessionStart", source)];
    assert.equal(outputs[1], "");
    assert.equal(outputs[source === "startup" ? 0 : 2], "");
    assert.match(
      JSON.parse(outputs.join("")).hookSpecificOutput.additionalContext,
      /GroveMemory tools/,
    );
  }
  symlinkSync(resolve("src"), join(claude, "src"), "dir");
  for (const script of [
    "~/.claude/src/hook.ts",
    '"$HOME/.claude/src/hook.ts"',
    '"${HOME}/.claude/src/hook.ts"',
    `--no-warnings "${resolve("src/hook.ts")}"`,
  ]) {
    const command = `GROVEMEMORY_CONFIG_DIR="$HOME/.grovememory/settings" node ${script}`;
    register(command, managed);
    assert.equal(plugin("SessionStart", "startup"), "", command);
    assert.equal(run(managed, "SessionStart", "startup"), "", command);
    assert.match(run(command, "SessionStart", "startup"), /GroveMemory tools/, command);
  }
  register(managed);
  assert.equal(plugin("SessionStart", "resume"), "");
  assert.match(run(managed, "SessionStart", "resume"), /GroveMemory tools/);
  register("echo grovememory hook", "node src/hook.ts");
  assert.match(plugin("SessionStart", "resume"), /GroveMemory tools/);
});

test("plugin 7 leaves prompt news to the manual hook and handles an uncovered tool batch", (t) => {
  const { setup, plugin, run, claude } = session(t);
  setup();
  const command = "env GROVEMEMORY_CLI=1 grovememory hook";
  const hooks = [{ type: "command", command }];
  writeFileSync(
    join(claude, "settings.local.json"),
    JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks }] } }),
  );
  const other = join(claude, "projects", "orchard", "shed.jsonl");
  writeFileSync(other, "");
  plugin("SessionStart", "startup");
  const lines: string[] = [];
  for (const [event, content] of [
    ["UserPromptSubmit", "Paint the gate blue."],
    ["PostToolBatch", "Keep the latch green."],
  ] as const) {
    lines.push(
      JSON.stringify({
        sessionId: "shed",
        uuid: "row" + lines.length,
        timestamp: new Date().toISOString(),
        isSidechain: false,
        type: "user",
        origin: { kind: "human" },
        message: { content },
      }),
    );
    writeFileSync(other, lines.join("\n") + "\n");
    const result = plugin(event);
    if (event === "UserPromptSubmit") assert.equal(result, "");
    const output = event === "UserPromptSubmit" ? run(command, event) : result;
    assert.ok(JSON.parse(output).hookSpecificOutput.additionalContext.includes(content));
    assert.equal(plugin("PostToolBatch"), "");
  }
});

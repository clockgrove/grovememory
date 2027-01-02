import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { toolInputs } from "../src/mcp.ts";
import { pastInputs } from "../src/past-tools.ts";
import { isTool, sessionArguments } from "../src/session-arguments.ts";

const schemas = { ...pastInputs, ...toolInputs() };
async function same(name: keyof typeof schemas, words: string[], expected: object) {
  for (const tokens of [words, [JSON.stringify(expected)]]) {
    const parsed = await sessionArguments(name, tokens, "current");
    assert.ok("args" in parsed);
    assert.deepEqual(
      parsed.args,
      name === "add_note" ? { ...expected, session: "current" } : expected,
    );
  }
}

test("session 1 plain history arguments match JSON", async () => {
  await same("past_find", ["why", "doesn't", "the", "blue", "gate", "open"], {
    query: "why doesn't the blue gate open",
  });
  await same("past_find", ["blue gate", "--project", "kiln", "--from", "2031-04-01"], {
    query: "blue gate",
    project: "kiln",
    from: "2031-04-01",
  });
  await same("past_grep", ["gate.*blue", "--kind", "run"], { pattern: "gate.*blue", kind: "run" });
  await same("past_grep", ["--flags", "", "--", "--help"], { pattern: "--help", flags: "" });
  await same("past_read", ["42", "--before", "0", "--after", "0"], {
    entry: 42,
    before: 0,
    after: 0,
  });
  await same("past_typed", ["--session", "--", "--kiln"], { session: "--kiln" });
  await same("past_typed", ["--session", "kiln"], { session: "kiln" });
});

test("session 2 plain decision arguments match JSON", async () => {
  await same("search_memory", ["blue", "gate", "--once"], { query: "blue gate", once: true });
  await same("statement_history", ["green"], { id: "green" });
  await same("what_holds", ["--project", "kiln", "--show", "once"], {
    project: "kiln",
    show: "once",
  });
  await same("what_changed", ["--since", "first"], { since: "first" });
  await same("add_note", ["gate", "sticks", "--basis", "inferred"], {
    text: "gate sticks",
    basis: "inferred",
  });
});

test("session 3 JSON keeps paging and identity and never falls back to search", async () => {
  const next = { project: "kiln", show: "brief", page: 2, cursor: "first", briefId: "blue" };
  const parsed = await sessionArguments("what_holds", [JSON.stringify(next)]);
  assert.ok("args" in parsed);
  assert.deepEqual(parsed.args, next);
  const note = await sessionArguments(
    "add_note",
    ['{"session":"other","text":"gate","basis":"relayed"}'],
    "current",
  );
  assert.ok("args" in note);
  assert.equal(note.args.session, "current");
  for (const tokens of [["  {broken"], ["{broken", "gate"]]) {
    const bad = await sessionArguments("past_find", tokens);
    assert.ok("error" in bad);
    assert.match(bad.error, /Invalid JSON/);
  }
});

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["src/grovememory.ts", "session", ...args], {
    encoding: "utf8",
    env: {},
  });
}

test("session 4 errors list safe arguments and a working example", async () => {
  const unknown = cli("private-marker");
  assert.equal(unknown.status, 1);
  assert.doesNotMatch(unknown.stderr, /private-marker/);
  for (const name of Object.keys(schemas)) assert.ok(unknown.stderr.includes(name));
  for (const [name, ...tokens] of [
    ["past_find"],
    ["past_read"],
    ["past_read", "42", "--after", "101"],
    ["past_read", "0x2a"],
    ["past_find", "--private-marker"],
    ["past_find", "gate", "--kind", "private-marker"],
    ["past_find", '{"private-marker":1}'],
    ["past_typed", "--session"],
    ["add_note", "--session", "private-marker"],
  ]) {
    assert.ok(name && isTool(name));
    const result = await sessionArguments(name, tokens, "private-marker");
    assert.ok("error" in result);
    assert.doesNotMatch(result.error, /private-marker/);
    assert.ok(result.error.includes("Example: grovememory session " + name + " "));
    for (const key of Object.keys(schemas[name].shape))
      if (name !== "add_note" || key !== "session") assert.ok(result.error.includes("--" + key));
  }
});

test("session 5 offline help describes each tool and its arguments", async () => {
  for (const [name, schema] of Object.entries(schemas)) {
    assert.ok(isTool(name));
    const result = cli(name, "--help");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^.+\nExample: grovememory session /);
    for (const key of Object.keys(schema.shape))
      if (name !== "add_note" || key !== "session") assert.ok(result.stdout.includes("--" + key));
    const sample = result.stdout
      .split("\n")[1]!
      .split(" ")
      .slice(4)
      .map((word) => word.replaceAll("'", ""));
    assert.ok("args" in (await sessionArguments(name, sample, "current")));
  }
});

test("mixed JSON never becomes positional text", async () => {
  for (const [name, ...tokens] of [
    ["past_find", "--project", "kiln", ' {"query":"blue gate"}'],
    ["past_find", "--project", "kiln", "{broken"],
    ["past_grep", "--", "{broken"],
    ["add_note", "--basis", "inferred", '{"text":"blue gate"}'],
  ] as const) {
    const parsed = await sessionArguments(name, tokens, "current");
    assert.ok("error" in parsed);
    assert.match(parsed.error, /Invalid JSON/);
  }
});

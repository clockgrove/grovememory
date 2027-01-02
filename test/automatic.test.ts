import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connected, isConnected, switches } from "../src/connect.ts";
import { home } from "./helpers/setup.ts";

const timestamp = "2031-04-01T10:00:00Z";
const row = (fields: object) => JSON.stringify({ timestamp, ...fields }) + "\n";
const prompt = (sessionId: string) => ({
  sessionId,
  uuid: "one",
  type: "user",
  promptSource: "typed",
  message: { content: "Shape a bowl." },
});
async function installed(t: TestContext, mode: object) {
  const h = await home(t);
  await mkdir(h.settings, { recursive: true });
  await writeFile(h.config, JSON.stringify(mode));
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "clay" });
  const path = join(h.logs, "clay.jsonl");
  const hook = (event = "SessionStart") =>
    execFileSync(process.execPath, ["src/grovememory.ts", "hook"], {
      env: h.env,
      encoding: "utf8",
      input: JSON.stringify({
        session_id: "clay",
        hook_event_name: event,
        transcript_path: path,
        cwd: h.root,
      }),
    });
  const search = ["session", "past_typed"];
  return { ...h, path, hook, search };
}

test("entry 3 manual, page and global switches stop automatic search", async (t) => {
  const h = await installed(t, { searchOnly: true });
  assert.match(h.hook(), /past_find/);
  const page = await switches(h.settings);
  await page.apply([{ id: "clay", revision: "1", on: false }], 1);
  assert.equal(h.hook(), "");
  assert.match(h.cli(h.search, 1), /switched GroveMemory off/);
  await page.apply([{ id: "clay", revision: "2", on: true }], 2);
  h.cli(["connect", "off"]);
  assert.equal(h.hook(), "");
  assert.match(h.cli(h.search, 1), /not connected/);
  const copy = join(h.logs, "copy.jsonl");
  await writeFile(copy, row({ ...prompt("copy"), forkedFrom: { sessionId: "clay" } }));
  assert.equal(await isConnected(h.settings, { session_id: "copy", transcript_path: copy }), false);
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "copy" });
  assert.match(h.cli(h.search, 1), /not connected/);
  h.cli(["connect", "on", "clay"]);
  assert.match(h.hook(), /past_find/);
  await writeFile(join(h.settings, "off"), "");
  assert.equal(h.hook(), "");
  assert.match(h.cli(h.search, 1), /switched GroveMemory off/);
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "" });
  assert.match(h.cli(h.search, 1), /switched GroveMemory off/);
});

test("entry 5 unknown starts wait for interactive evidence and register for page controls", async (t) => {
  const h = await installed(t, { autoConnect: true });
  assert.equal(h.hook(), "");
  assert.match(h.cli(h.search, 1), /not connected/);
  await writeFile(h.path, row(prompt("clay")));
  assert.match(h.hook("UserPromptSubmit"), /past_find/);
  assert.deepEqual(await connected(h.settings), [{ session: "clay" }]);
  assert.match(h.cli(h.search), /No session history/);
  await writeFile(h.config, JSON.stringify({ autoConnect: false }));
  assert.equal(h.hook(), "");
  assert.match(h.cli(h.search, 1), /not connected/);
});

test("entry 5 unattended runs need a manual connection in each agent", async (t) => {
  for (const interactive of [false, true]) {
    const h = await installed(t, { autoConnect: true });
    const pilot =
      row({
        type: "session.start",
        data: { sessionId: "pilot" },
        timestamp: "2031-04-01T09:00:00Z",
      }) +
      row({
        type: "user.message",
        id: "one",
        data: {
          delivery: "idle",
          content: "Make a bowl.",
          ...(interactive && { clientTurnId: "abc" }),
        },
      });
    for (const [session_id, log] of [
      ["pilot", pilot],
      ["clay", row({ ...prompt("clay"), promptSource: interactive ? "typed" : "sdk" })],
      [
        "roll",
        row({
          type: "session_meta",
          payload: { id: "roll", source: interactive ? "cli" : "exec" },
        }),
      ],
    ] as const) {
      const transcript_path = join(h.logs, session_id + ".jsonl");
      await writeFile(transcript_path, log);
      const check = () => isConnected(h.settings, { session_id, transcript_path });
      assert.equal(await check(), interactive, session_id);
      if (!interactive) {
        if (session_id === "clay") assert.equal(h.hook(), "");
        h.cli(["connect", "on", session_id]);
        assert.equal(await check(), true);
      }
    }
  }
});

test("entry 6 an unanswered decisions installation keeps manual connections only", async (t) => {
  const h = await installed(t, { since: "all", limit: 2 });
  await writeFile(h.path, row(prompt("clay")));
  assert.equal(h.hook(), "");
  h.cli(["connect", "on"]);
  assert.match(h.hook(), /past_find/);
});

test("entry 8 connect shows the default and both kinds of manual switch", async (t) => {
  const h = await installed(t, { searchOnly: true });
  h.cli(["connect", "on", "pot"]);
  h.cli(["connect", "off", "clay"]);
  assert.equal(
    h.cli(["connect"]),
    "New sessions connect automatically for search.\nSwitched by hand:\nclay off\npot on\n",
  );
  await writeFile(h.config, JSON.stringify({ autoConnect: true }));
  assert.match(h.cli(["connect"]), /^New interactive sessions connect automatically/);
  await writeFile(h.config, "{}");
  assert.match(h.cli(["connect"]), /^New sessions do not connect automatically/);
});

test("entry 3 search discovers a late fork before the next session call", async (t) => {
  for (const event of ["UserPromptSubmit", "PostToolBatch"]) {
    const h = await installed(t, { searchOnly: true });
    h.cli(["connect", "off", "kiln"]);
    assert.match(h.hook(), /past_find/);
    await writeFile(h.path, "");
    assert.equal(h.hook(event), "");
    await appendFile(h.path, row({ ...prompt("clay"), forkedFrom: { sessionId: "kiln" } }));
    assert.equal(h.hook(event), "");
    assert.match(h.cli(h.search, 1), /not connected/);
  }
});

const pilotStart = row({
  type: "session.start",
  data: { sessionId: "pilot" },
  timestamp: "2031-04-01T09:00:00Z",
});
const pilotInput = (human: boolean) =>
  row({
    type: "user.message",
    id: human ? "first" : "second",
    data: { delivery: "idle", content: "Shape a bowl.", ...(human && { clientTurnId: "abc" }) },
  });

test("entry 5 resumed sessions follow Claude and Copilot reader precedence", async (t) => {
  const h = await installed(t, { autoConnect: true });
  const sdk = row({ ...prompt("clay"), promptSource: "sdk" });
  const human = row({ ...prompt("clay"), uuid: "two", origin: { kind: "human" } });
  for (const [session_id, first, next, expected] of [
    ["clay", sdk, human, true],
    ["pilot", pilotStart + pilotInput(true), pilotInput(false), false],
  ] as const) {
    for (const cached of [false, true]) {
      const home = cached ? h : await installed(t, { autoConnect: true });
      const transcript_path = join(home.logs, session_id + ".jsonl");
      const check = () => isConnected(home.settings, { session_id, transcript_path });
      await writeFile(transcript_path, first);
      if (cached) assert.equal(await check(), !expected);
      await appendFile(transcript_path, next);
      assert.equal(await check(), expected);
      assert.equal(await isConnected(home.settings, { session_id }), expected);
    }
  }
});

test("entry 5 Claude commands without origin count only for interactive input", async (t) => {
  const h = await installed(t, { autoConnect: true });
  for (const [session_id, content] of [
    ["shell", "<bash-input>echo clay</bash-input>"],
    ["build", "<command-name>/build</command-name><command-args>the gate please</command-args>"],
  ] as const) {
    const transcript_path = join(h.logs, session_id + ".jsonl");
    const command = { sessionId: session_id, type: "user", uuid: "one", message: { content } };
    const fresh = await installed(t, { autoConnect: true });
    await writeFile(fresh.path, row({ ...command, sessionId: "clay" }));
    assert.match(fresh.hook("PostToolBatch"), /past_find/);
    const check = () => isConnected(h.settings, { session_id, transcript_path });
    await writeFile(transcript_path, row({ ...command, promptSource: "sdk" }));
    assert.equal(await check(), false);
    await appendFile(transcript_path, row({ ...command, uuid: "two" }));
    assert.equal(await check(), true);
  }
});

test("entry 5 Copilot delivers instructions on the first classified tool result", async (t) => {
  const h = await installed(t, { autoConnect: true });
  const root = join(h.root, "session-state");
  await mkdir(join(root, "pilot"), { recursive: true });
  const path = join(root, "pilot", "events.jsonl");
  const run = (event: string) =>
    execFileSync(process.execPath, ["src/grovememory.ts", "hook", h.logs, root], {
      env: { ...h.env, GROVEMEMORY_COPILOT_EVENT: event },
      input: JSON.stringify({ sessionId: "pilot", cwd: h.root }),
      encoding: "utf8",
    });
  await writeFile(path, pilotStart);
  assert.equal(run("sessionStart"), "");
  assert.equal(run("userPromptSubmitted"), "");
  await appendFile(path, pilotInput(true));
  assert.match(run("postToolUse"), /past_find/);
  assert.equal(run("postToolUse"), "");
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { switches } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { home } from "./helpers/setup.ts";

test("setup checks and repairs only its Antigravity CLI start command and uninstall removes it", async (t) => {
  const h = await home(t, false);
  await writeFile(join(h.root, "agy"), '#!/bin/sh\ntest "$1" = "--version"\n', { mode: 0o700 });
  const file = join(h.root, ".gemini/config/hooks.json");
  const read = () => readFile(file, "utf8").then(JSON.parse);
  const other = { type: "command", command: "echo keep" };
  const before = {
    lantern: { SessionStart: [other] },
    grovememory: { SessionStart: [other], Stop: [other] },
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(before));
  assert.match(h.cli(["setup", "--search-only"]), /Antigravity hook OK/);
  assert.match(await readFile(h.unit, "utf8"), /antigravity-cli\/brain/);
  const installed = await read();
  assert.deepEqual(
    installed.grovememory.SessionStart.map((h: { type: string }) => h.type),
    ["command", "command"],
  );
  const changed = await read();
  changed.grovememory.SessionStart[1].command = "GROVEMEMORY_ANTIGRAVITY_MANAGED=1 old";
  await writeFile(file, JSON.stringify(changed));
  assert.match(h.cli(["setup", "--check"], 1), /Antigravity hook is missing or invalid/);
  assert.deepEqual(await read(), changed);
  h.cli(["setup", "--search-only"]);
  assert.match(h.cli(["setup", "--check"]), /Antigravity hook OK/);
  assert.deepEqual(await read(), installed);
  h.cli(["uninstall"]);
  assert.deepEqual(await read(), before);
});

test("Antigravity CLI start instructions and shell search follow the session connection", async (t) => {
  const h = await home(t, false);
  const brain = join(h.root, ".gemini/antigravity-cli/brain");
  await mkdir(brain, { recursive: true });
  h.cli(["setup", "--search-only"]);
  const file = join(h.root, ".gemini/config/hooks.json");
  const [{ command }] = JSON.parse(await readFile(file, "utf8")).grovememory.SessionStart;
  const id = "orchard";
  const transcript = join(brain, id, ".system_generated/logs/transcript.jsonl");
  const start = (transcriptPath = transcript) =>
    execFileSync("/bin/sh", ["-c", command], {
      input: JSON.stringify({
        hookEventName: "SessionStart",
        conversationId: id,
        rootConversationId: id,
        transcriptPath,
        cwd: h.root,
      }),
      env: h.env,
      encoding: "utf8",
    });
  assert.equal(
    start(join(h.root, ".gemini/antigravity/brain", id, ".system_generated/logs/transcript.jsonl")),
    "",
  );
  const [
    {
      systemMessage: { systemMessage: message },
    },
  ] = JSON.parse(start()).injectSteps;
  assert.match(message, /grovememory session past_find/);
  assert.doesNotMatch(message, /what_holds|add_note/);
  Object.assign(h.env, {
    ANTIGRAVITY_CONVERSATION_ID: id,
    ANTIGRAVITY_ROOT_CONVERSATION_ID: id,
    CLAUDE_CODE_SESSION_ID: "launcher",
  });
  const project = join(h.logs, "lantern");
  await mkdir(project, { recursive: true });
  await writeFile(
    join(project, "kiln.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "lamp",
      sessionId: "kiln",
      isSidechain: false,
      timestamp: "2021-01-01T00:00:00.000Z",
      origin: { kind: "human" },
      message: { role: "user", content: "Choose cobalt for the lantern." },
    }) + "\n",
  );
  await scanHistory({
    roots: [h.logs],
    settings: h.settings,
    record: h.env.GROVEMEMORY_DIR,
    readers: 1,
  });
  const find = (code = 0) => h.cli(["session", "past_find", "cobalt"], code);
  assert.match(find(), /Choose cobalt for the lantern/);
  const pause = join(h.settings, "off");
  await writeFile(pause, "");
  assert.equal(start(), "");
  assert.match(find(1), /switched GroveMemory off/);
  await rm(pause);
  const control = await switches(h.settings);
  await control.apply([{ id, revision: "1", on: false }], 1);
  assert.equal(start(), "");
  assert.match(find(1), /switched GroveMemory off/);
  await control.apply([{ id, revision: "2", on: true }], 2);
  h.cli(["connect", "off"]);
  assert.equal(start(), "");
  assert.match(find(1), /connect on in Antigravity CLI/);
  await writeFile(h.config, JSON.stringify({ autoConnect: false }));
  await rm(join(h.settings, "sessions", id));
  assert.equal(start(), "");
  assert.match(find(1), /connect on in Antigravity CLI/);
  await writeFile(h.config, JSON.stringify({ autoConnect: true }));
  assert.equal(start(), "");
  assert.match(find(1), /connect on in Antigravity CLI/);
  await writeFile(
    join(dirname(brain), "history.jsonl"),
    JSON.stringify({
      conversationId: id,
      display: "Search the latest logs",
      timestamp: 1700000000000,
      workspace: h.root,
    }) + "\n",
  );
  assert.match(start(), /session past_find/);
  assert.match(find(), /Choose cobalt for the lantern/);
  await writeFile(h.config, JSON.stringify({ autoConnect: false }));
  const databases = join(dirname(brain), "conversations");
  await mkdir(databases);
  {
    using db = new DatabaseSync(join(databases, id + ".db"));
    db.exec(
      "CREATE TABLE parent_references (parent_conversation_id TEXT); INSERT INTO parent_references VALUES ('original')",
    );
  }
  h.cli(["connect", "on", "original"]);
  assert.match(start(), /session past_find/);
  assert.equal(await readFile(join(h.settings, "origins", id), "utf8"), "original");
  assert.match(find(), /Choose cobalt for the lantern/);
  h.cli(["connect", "off", "original"]);
  assert.equal(start(), "");
  assert.match(find(1), /connect on in Antigravity CLI/);
  assert.match(h.cli(["connect", "on"]), /session past_find/);
  assert.match(start(), /session past_find/);
  assert.match(find(), /Choose cobalt for the lantern/);
  assert.match(h.cli(["session", "what_holds"], 1), /supports search only/);
});

import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { constants, getPriority } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { switches } from "../src/connect.ts";
import { feed } from "../src/feed.ts";
import { historyFile } from "../src/history-store.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const off =
  "Decisions are off. Run grovememory setup and choose search with decisions to turn them on.";
const content = "Glaze the lantern in cobalt.";
const read = (path: string) => readFile(path, "utf8");

test("interactive search only skips GitHub, keys, prices and model downloads", async (t) => {
  const h = await home(t);
  await writeFile(join(h.root, "gh"), '#!/bin/sh\ntouch "$HOME/asked"\nexit 1\n');
  const out = h.setup("search\n", 0, false, true);
  assert.match(out, /Search only \(search\) or search with decisions \(decisions\)/);
  assert.doesNotMatch(
    out,
    /Models key|Read from|spend|judging limit|fetch models|Search models|Cloudflare/,
  );
  assert.equal(existsSync(join(h.root, "asked")), false);
  assert.deepEqual(JSON.parse(await read(h.config)), { searchOnly: true });
});

test("paused search starts deliver help once on the next enabled prompt", async (t) => {
  const h = await home(t);
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "kiln" });
  h.cli(["setup", "--search-only"]);
  h.cli(["connect", "on"]);
  const run = (event: string) =>
    execFileSync(process.execPath, ["src/grovememory.ts", "hook"], {
      input: JSON.stringify({ session_id: "kiln", hook_event_name: event, cwd: h.root }),
      env: h.env,
      encoding: "utf8",
    });
  const pause = join(h.settings, "off");
  await writeFile(pause, "");
  assert.equal(run("SessionStart"), "");
  assert.equal(run("UserPromptSubmit"), "");
  await rm(pause);
  assert.equal(run("PostToolUse"), "");
  const output = JSON.parse(run("UserPromptSubmit")).hookSpecificOutput;
  assert.equal(output.hookEventName, "UserPromptSubmit");
  assert.match(output.additionalContext, /session past_find/);
  assert.equal(run("UserPromptSubmit"), "");

  const session = await switches(h.settings);
  await session.apply([{ id: "kiln", revision: "1", on: false }], 1);
  assert.equal(run("SessionStart"), "");
  await session.apply([{ id: "kiln", revision: "2", on: true }], 2);
  assert.deepEqual(JSON.parse(run("UserPromptSubmit")).hookSpecificOutput, output);
  assert.equal(run("UserPromptSubmit"), "");
});

test("Copilot defers search help until the next prompt or tool result", async (t) => {
  const h = await home(t);
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "kiln" });
  h.cli(["setup", "--search-only"]);
  h.cli(["connect", "on"]);
  const run = (event: string) =>
    execFileSync(process.execPath, ["src/grovememory.ts", "hook"], {
      input: JSON.stringify({ sessionId: "kiln", cwd: h.root }),
      env: { ...h.env, GROVEMEMORY_COPILOT_EVENT: event },
      encoding: "utf8",
    });
  assert.equal(run("postToolUse"), "");
  assert.equal(run("sessionStart"), "");
  const help = JSON.parse(run("userPromptSubmitted")).additionalContext;
  assert.match(help, /session past_find/);
  assert.doesNotMatch(help, /session what_holds/);
  assert.equal(run("postToolUse"), "");
  assert.equal(run("preCompact"), "");
  assert.deepEqual(JSON.parse(run("postToolUse")), { additionalContext: help });
  assert.equal(run("userPromptSubmitted"), "");
});

test("unattended search only checks and answers decision tools locally", async (t) => {
  const h = await home(t);
  await rm(join(h.root, "gh"));
  Object.assign(h.env, {
    CLAUDE_CODE_SESSION_ID: "kiln",
    GROVEMEMORY_SERVER: "https://unused.invalid",
  });
  assert.match(h.cli(["setup", "--search-only"]), /Ready\./);
  assert.match(h.cli(["setup", "--check"]), /Feeder service OK/);
  const service = await read(h.unit);
  assert.match(service, /--search-only/);
  assert.doesNotMatch(service, /--since|--all|--max-usd|GROVEMEMORY_SERVER/);
  assert.match(h.cli(["connect", "on"]), /session past_find/);
  const hook = execFileSync(process.execPath, ["src/grovememory.ts", "hook"], {
    input: JSON.stringify({ session_id: "kiln", hook_event_name: "SessionStart", cwd: h.root }),
    env: h.env,
    encoding: "utf8",
  });
  const help = JSON.parse(hook).hookSpecificOutput.additionalContext;
  assert.match(help, /session past_find/);
  assert.doesNotMatch(help, /session what_holds/);
  assert.equal(h.cli(["session", "what_holds"]).trim(), off);
  const client = new Client({ name: "test", version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: ["src/stdio.ts"], env: h.env }),
    );
    for (const tool of (await client.listTools()).tools)
      if (tool.name.startsWith("past_")) assert.doesNotMatch(tool.description!, /what_holds/);
    for (const [name, args] of Object.entries({
      what_holds: {},
      what_changed: { since: "prior" },
      statement_history: { id: "clay" },
      search_memory: { query: "clay" },
      add_note: { text: "Clay", basis: "inferred", session: "kiln" },
    }))
      assert.deepEqual(await client.callTool({ name, arguments: args }), {
        content: [{ type: "text", text: off }],
      });
  } finally {
    await client.close();
  }
});

test("a fresh service finds existing logs offline and upgrading reads them without replacing history", async (t) => {
  const h = await home(t);
  const project = join(h.logs, "pots");
  await mkdir(project);
  await writeFile(
    join(project, "kiln.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "lamp",
      sessionId: "kiln",
      isSidechain: false,
      timestamp: "2021-01-01T00:00:00.000Z",
      origin: { kind: "human" },
      message: { role: "user", content },
    }) + "\n",
  );
  assert.equal(existsSync(h.dir), false);
  const providers = h.env.NODE_OPTIONS;
  h.env.NODE_OPTIONS =
    "--import=data:text/javascript," +
    encodeURIComponent(`
    import {Socket} from "node:net";
    import {writeFileSync} from "node:fs";
    globalThis.fetch = Socket.prototype.connect = () => {
      writeFileSync(process.env.HOME+"/request","");
      throw new Error("Unexpected network request");
    };
  `);
  Object.assign(h.env, { CLAUDE_CODE_SESSION_ID: "kiln" });
  h.cli(["setup", "--search-only"]);
  const root = join(h.logs, "*");
  const args = [join(import.meta.dirname, "../src/grovememory.ts"), "feed", "--search-only", root];
  const command = [process.execPath, ...args];
  if (process.platform === "darwin") {
    const plist = execFileSync("plutil", ["-convert", "json", "-o", "-", h.unit], {
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(plist).ProgramArguments, command);
  } else {
    const escaped = command.map((arg) =>
      JSON.stringify(arg.replaceAll("%", "%%").replaceAll("$", () => "$$")),
    );
    assert.deepEqual((await read(h.unit)).match(/^ExecStart=.*$/gm), [
      "ExecStart=" + escaped.join(" "),
    ]);
  }
  const child = spawn(process.execPath, args, {
    env: h.env,
    timeout: 20000,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exit = once(child, "exit");
  const find = () => h.cli(["session", "past_find", JSON.stringify({ query: "cobalt" })]);
  try {
    const lines = createInterface({ input: child.stderr });
    const [line] = await Promise.race([once(lines, "line"), exit]);
    assert.equal(line, "First session history scan complete.");
    assert.equal(getPriority(child.pid), constants.priority.PRIORITY_LOW);
    h.cli(["connect", "on"]);
    assert.ok(find().includes(content));
  } finally {
    child.kill();
    await exit;
  }
  assert.equal(child.exitCode, 0);
  assert.equal(existsSync(join(h.root, "request")), false);
  const path = historyFile(h.env.GROVEMEMORY_DIR);
  const original = await stat(path);
  h.env.NODE_OPTIONS = providers;
  assert.match(h.setup("decisions\nrefused\n", 1, false, true), /refused/);
  assert.deepEqual(JSON.parse(await read(h.config)), { searchOnly: true });
  assert.match(h.cli(["setup", "--check"]), /Feeder service OK/);
  assert.ok(find().includes(content));
  const out = h.setup("decisions\nmade-up\neverything\n2\n", 0, false, true);
  assert.match(out, /Models key \(AI Gateway/);
  assert.match(out, /Everything - 1 new messages, about \$0.0043/);
  assert.match(out, /Most to spend/);
  assert.match(out, /fetch models/);
  assert.deepEqual(JSON.parse(await read(h.config)), { since: "all", limit: 2 });
  const upgraded = await read(h.unit);
  assert.match(upgraded, /--all/);
  assert.doesNotMatch(upgraded, /--search-only/);
  assert.equal((await stat(path)).ino, original.ino);
  assert.ok(find().includes(content));
  assert.match(h.cli(["session", "what_holds"]), /View: every project/);

  // Run the all-history feeder against the same folders with the suite's scripted model.
  const stop = new AbortController();
  const record = new MemoryRecord(
    new LocalFolder(h.env.GROVEMEMORY_DIR),
    testRedactor(),
    undefined,
    undefined,
    (item) => (written) => {
      if (written && item.kind === "decision") stop.abort();
    },
  );
  await feed(
    {
      folders: [root],
      settings: h.settings,
      mostUsd: 2,
      openRecord: () => record,
      openModels: async () => scripted({ writes: { [content]: [{}] } }).models,
      openSearch: async () => search,
      nowCalled: async () => undefined,
    },
    AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]),
  );
  assert.deepEqual(
    (await record.items()).filter((item) => item.kind === "decision").map((item) => item.text),
    [content],
  );
});

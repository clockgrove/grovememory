import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { connect } from "../../src/connect.ts";
import { createServer as memoryServer } from "../../src/mcp.ts";
import { openRecord } from "../../src/open.ts";
import { said } from "../helpers/items.ts";
import { testRedactor } from "../helpers/redactor.ts";

const readOnly = ["--permission", "--allow-fs-read=*"];
const offline = [...readOnly, "--allow-fs-write=*"];
const key = "invented-session-value";

async function fixture(t: TestContext, agent = "CODEX_THREAD_ID") {
  const home = await mkdtemp(join(tmpdir(), "memory-shell-"));
  const folders: string[] = [];
  t.after(async () => {
    for (const folder of folders) await chmod(folder, 0o700);
    await rm(home, { recursive: true });
  });
  const settings = join(home, "settings");
  const record = join(home, "record");
  const index = join(home, "index");
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    [agent]: "garden",
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: record,
    GROVEMEMORY_INDEX_DIR: index,
    GROVEMEMORY_SERVER: "",
  };
  await connect(settings, "garden", true);
  await writeFile(join(settings, "session-key"), key, { mode: 0o600 });
  await mkdir(index);
  const memory = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("green", 1, { applies: "everywhere" }))
    await memory.add(item);
  await memory.finishChanges();

  async function lock() {
    for (const root of [settings, record, index]) {
      folders.push(root);
      for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
        const path = join(file.parentPath, file.name);
        if (file.isDirectory()) folders.push(path);
        else await chmod(path, 0o400);
      }
    }
    for (const folder of folders) await chmod(folder, 0o500);
  }
  async function run(flags: string[], ...args: string[]) {
    const child = spawn(process.execPath, [...flags, "src/grovememory.ts", ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [[status], stdout, stderr] = await Promise.all([
      once(child, "close"),
      text(child.stdout),
      text(child.stderr),
    ]);
    return { status, stdout, stderr };
  }
  return { env, memory, settings, record, index, lock, run };
}

test("entry 1 reads both views with no stdin, writes or subprocesses", async (t) => {
  const { run, lock } = await fixture(t);
  await lock();
  for (const args of [["what_holds"], ["statement_history", '{"id":"green"}']]) {
    const { status, stdout, stderr } = await run(readOnly, "session", ...args);
    assert.equal(status, 0, stderr);
    assert.equal(stderr, "");
    assert.match(stdout, /\[green\]/);
  }
});

test("entry 2 reports blocked folders and offline server without exposing credentials", async (t) => {
  const { run, lock, settings, index, record, env } = await fixture(t);
  await lock();
  async function blocked(target: string, flags: string[], ...args: string[]) {
    const { status, stdout, stderr } = await run(flags, ...args);
    assert.equal(status, 1, stderr);
    assert.equal(stdout, "");
    assert.ok(stderr.includes(target), stderr);
    assert.match(stderr, /^.*outside the sandbox.*\n$/);
    assert.ok(!stderr.includes(key));
  }
  for (const action of ["on", "off"]) {
    await blocked(settings, [], "connect", action);
    await blocked(settings, readOnly, "connect", action);
  }
  await blocked(index, offline, "session", "search_memory", '{"query":"gate"}');
  await blocked(
    record,
    offline,
    "session",
    "add_note",
    '{"text":"The gate sticks.","basis":"inferred"}',
  );
  // Reach the redactor with a writable record but nowhere to save its first key.
  await chmod(record, 0o700);
  await blocked(settings, offline, "session", "add_note", '{"text":"Gate","basis":"inferred"}');
  env.GROVEMEMORY_SERVER = "https://garden.invalid";
  await blocked("garden.invalid", offline, "session", "what_holds");
});

test("entry 3 bad JSON, tools and arguments identify the mistake even under restrictions", async (t) => {
  const { run, lock } = await fixture(t);
  await lock();
  for (const [name, ...args] of [
    ["what_holds", "session", "what_holds", "{"],
    ["unknown_tool", "session", "unknown_tool"],
    ["query", "session", "search_memory", '{"query":42}'],
    ["basis", "session", "add_note", '{"text":"gate","basis":"heard"}'],
    ["session", "connect", "on", "../gate"],
  ] as const) {
    const { status, stderr } = await run(args[0] === "session" ? offline : [], ...args);
    assert.equal(status, 1, stderr);
    assert.ok(stderr.includes(name), stderr);
    assert.doesNotMatch(stderr, /sandbox|\n +at /);
  }
});

test("entry 9 Claude Code and Copilot read locally and through authenticated MCP", async (t) => {
  for (const agent of ["CLAUDE_CODE_SESSION_ID", "COPILOT_AGENT_SESSION_ID"]) {
    const { run, memory, env } = await fixture(t, agent);
    let reached = false;
    const server = createServer(async (req, res) => {
      reached = true;
      assert.equal(req.url, "/mcp");
      assert.equal(req.headers.authorization, "Bearer " + key);
      assert.equal(req.headers["grovememory-session"], "garden");
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      const mcp = memoryServer({ record: memory });
      res.on("close", () => mcp.close());
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    });
    server.listen(0, "127.0.0.1");
    t.after(() => {
      server.close();
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    for (const endpoint of ["", `http://127.0.0.1:${address.port}`]) {
      env.GROVEMEMORY_SERVER = endpoint;
      const { status, stdout, stderr } = await run([], "session", "what_holds");
      assert.equal(status, 0, stderr);
      assert.equal(reached, Boolean(endpoint));
      assert.match(stdout, /\[green\]/);
    }
  }
});

test("entry 9 session explains invalid dates and query types", async (t) => {
  const { run } = await fixture(t, "CLAUDE_CODE_SESSION_ID");
  for (const [tool, json, reason] of [
    [
      "what_holds",
      '{"at":"yesterday"}',
      "Give a date with a time and zone, such as 2031-04-02T17:00:00Z.",
    ],
    ["search_memory", '{"query":42}', "expected string, received number"],
  ] as const) {
    const { status, stderr } = await run([], "session", tool, json);
    assert.equal(status, 1);
    assert.ok(stderr.includes(reason), stderr);
  }
});

test("entry 9 session shows help for extra arguments", async (t) => {
  const { run } = await fixture(t, "COPILOT_AGENT_SESSION_ID");
  const { status, stderr } = await run([], "session", "what_holds", "{}", "extra");
  assert.equal(status, 1);
  assert.match(stderr, /GroveMemory tools in your shell:/);
  assert.match(stderr, /search_memory '{"query":"subject"}'/);
});

test("entry 9 session keeps the settings diagnostic for a refused redirect", async (t) => {
  const { run, env } = await fixture(t, "CLAUDE_CODE_SESSION_ID");
  const server = createServer((_req, res) => {
    res.writeHead(302, { Location: "/login" }).end();
  });
  server.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  env.GROVEMEMORY_SERVER = `http://127.0.0.1:${address.port}`;
  const { status, stderr } = await run([], "session", "what_holds");
  assert.equal(status, 1);
  assert.equal(
    stderr,
    "Could not call GroveMemory. Check the arguments, settings and key permissions.\n",
  );
});

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { ScriptedEmbedder } from "@clockgrove/groveindex";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer as memoryServer } from "../src/mcp.ts";
import { scanHistory } from "../src/history-store.ts";
import { openRecord } from "../src/open.ts";
import { openSearch } from "../src/search.ts";
import { day, readingOf, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("the skill's commands run on an invented record and local history", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "skill-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, "record");
  const settings = join(cwd, "settings");
  const session = "orchard-2031-04-01";
  const env = {
    HOME: cwd,
    GROVEMEMORY_DIR: folder,
    GROVEMEMORY_CONFIG_DIR: settings,
    CLAUDE_CODE_SESSION_ID: session,
    GROVEMEMORY_TIME_ZONE: "UTC",
  };
  const record = openRecord(env, testRedactor());
  const text = "Check the blue gate latch with --finish.";
  await record.add({ kind: "message", id: "m1", session, saidAt: day(1), text });
  for (const { receivedAt: _, ...item } of readingOf("m1")) await record.add(item);

  const logs = join(cwd, ".claude/projects");
  await mkdir(join(logs, "kiln"), { recursive: true });
  await writeFile(
    join(logs, "kiln", session + ".jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "u1",
      timestamp: day(1),
      sessionId: session,
      origin: { kind: "human" },
      message: { content: text },
    }) + "\n",
  );
  await scanHistory({
    roots: [logs],
    settings,
    record: folder,
    projects: { [session]: "kiln" },
  });

  const skill = await readFile("skills/grovememory/SKILL.md", "utf8");
  const guide = await readFile("skills/grovememory/reference.md", "utf8");
  const examples = new Set(
    [...(skill + "\n" + guide).matchAll(/(?:^|`)grovememory ([^`\n]+)(?:`|$)/gm)].map(
      (match) => match[1]!,
    ),
  );
  const cli = resolve("src/grovememory.ts");
  function args(name: string) {
    if (examples.has(name)) return [cli, ...name.split(" ")];
    const matches = [...examples].filter((words) => words.startsWith(name + " "));
    assert.equal(matches.length, 1, name);
    return [cli, ...matches[0]!.split(" ")];
  }
  const run = (name: string) =>
    execFileSync(process.execPath, args(name), { cwd, env, encoding: "utf8" });
  assert.match(run("--help"), /erase/);
  assert.match(run("before"), /--sample/);
  assert.match(run("status"), /Better ordering: off/);
  assert.equal(JSON.parse(run("daily")).day, "2031-04-02");
  assert.match(run("export"), /Wrote 0 records to orchard-decisions/);
  const page = spawn(process.execPath, args("past-page"), { cwd, env });
  const closed = once(page, "close");
  try {
    const [line] = await Promise.race([once(page.stdout, "data"), closed]);
    assert.match(String(line), /^http:\/\/127\.0\.0\.1:/);
  } finally {
    page.kill();
    await closed;
  }
  const decision = "claude-abcde123-4567-4abc-8901-23456789abcd-d1";
  for (const { receivedAt: _, ...item } of said(decision, 1, {
    text: "Keep the garden gate shut.",
  }))
    await record.add(item);
  run("connect on");
  assert.ok(run("connect").includes(session));
  await writeFile(join(settings, "session-key"), "invented-session-key", { mode: 0o600 });
  // Serve the record locally so search and note redaction need no live models.
  const search = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(cwd, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  const server = createServer(async (req, res) => {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const mcp = memoryServer({ record, search });
    res.on("close", () => mcp.close());
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await search.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const connected = { ...env, GROVEMEMORY_SERVER: `http://127.0.0.1:${address.port}` };
  const expected = new Map([
    ["what_holds", /\[claude-abcde\]/],
    ["what_changed", /CHANGE to \[claude-abcde\]/],
    ["statement_history", /HOLDS \[claude-abcde\]/],
    ["search_memory", /Keep the garden gate shut/],
    ["past_find", /#1 .*orchard-2031/],
    ["past_grep", /Check the blue gate latch with --finish/],
    ["past_read", /Check the blue gate latch/],
    ["past_typed", /Check the blue gate latch/],
    ["add_note", /Saved as your session's inferred note/],
  ]);
  const calls = [...examples].filter((line) => line.startsWith("session "));
  assert.equal(calls.length, 13);
  for (const example of calls) {
    const words = example.split(" ");
    const result = words.includes("--help") ? /--query/ : expected.get(words[1]!);
    assert.ok(result, example);
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...words], {
      cwd,
      env: connected,
    });
    assert.match(stdout, result, example);
  }
  assert.match(run("erase --history"), /Removed 1 local history entries/);
  assert.deepEqual(JSON.parse(run("reread")).messages, ["m1"]);
  assert.match(run("erase m1"), /Erased here for good: 2 items/);
  assert.deepEqual(await record.erased(), ["m1", "m1-r"]);
  assert.match(run("erase claude-abcde"), /Erased here for good: 2 items/);
  assert.deepEqual((await record.erased()).sort(), [decision, `m-${decision}`, "m1", "m1-r"]);
});

import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { connect, switches } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { openRecord } from "../src/open.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

async function server(t: TestContext, searchOnly: boolean, identified: boolean, current = "bud") {
  const h = await home(t);
  await mkdir(h.settings, { recursive: true });
  await writeFile(h.config, JSON.stringify({ searchOnly }));
  await mkdir(join(h.logs, "field"));
  await writeFile(
    join(h.logs, "field", "flowers.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "rose",
      sessionId: "flowers",
      isSidechain: false,
      timestamp: "2026-01-01T00:00:00Z",
      origin: { kind: "human" },
      message: { role: "user", content: "Choose indigo for the trellis." },
    }) + "\n",
  );
  await scanHistory({
    settings: h.settings,
    roots: [h.logs],
    record: h.env.GROVEMEMORY_DIR,
    readers: 1,
  });
  const client = new Client({ name: "test", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["src/grovememory.ts", "stdio"],
      env: {
        ...h.env,
        GROVEMEMORY_ANTIGRAVITY_MANAGED: "1",
        CLAUDE_CODE_SESSION_ID: "launcher",
        ...(identified && {
          ANTIGRAVITY_CONVERSATION_ID: current,
          ANTIGRAVITY_ROOT_CONVERSATION_ID: "branch",
        }),
      },
    }),
  );
  const find = () => client.callTool({ name: "past_find", arguments: { query: "indigo" } });
  return { ...h, client, find };
}

const quiet = { content: [{ type: "text", text: "GroveMemory is off. Go by your own notes." }] };

test("Antigravity MCP rechecks the root connection and switches before searches and decisions", async (t) => {
  const { settings, client, find } = await server(t, false, true);
  const read = () => client.callTool({ name: "what_holds", arguments: {} });
  const note = () =>
    client.callTool({
      name: "add_note",
      arguments: { session: "launcher", text: "Use a trellis.", basis: "inferred" },
    });
  await connect(settings, "bud", true);
  assert.deepEqual(await find(), quiet);
  assert.deepEqual(await read(), quiet);
  assert.deepEqual(await note(), quiet);
  await connect(settings, "branch", true);
  assert.match(JSON.stringify(await read()), /View: every project/);
  assert.match(JSON.stringify(await find()), /Choose indigo/);
  const control = await switches(settings);
  await control.apply([{ id: "branch", revision: "1", on: false }], 1);
  assert.deepEqual(await find(), quiet);
  assert.deepEqual(await note(), quiet);
  await control.apply([{ id: "branch", revision: "2", on: true }], 2);
  await writeFile(join(settings, "off"), "");
  assert.deepEqual(await find(), quiet);
  await rm(join(settings, "off"));
  await connect(settings, "branch", false);
  assert.deepEqual(await read(), quiet);
  assert.deepEqual(await find(), quiet);
});

test("Search-only MCP honors manual disconnection with an Antigravity root", async (t) => {
  const { settings, find } = await server(t, true, true);
  await connect(settings, "branch", false);
  assert.deepEqual(await find(), quiet);
  await connect(settings, "branch", true);
  assert.match(JSON.stringify(await find()), /Choose indigo/);
});

test("Unidentified Antigravity MCP cannot use the launching session for decisions", async (t) => {
  const { settings, find, client } = await server(t, false, false);
  await connect(settings, "launcher", true);
  assert.deepEqual(await find(), quiet);
  assert.deepEqual(await client.callTool({ name: "what_holds", arguments: {} }), quiet);
});

test("Search-only stdio lists just four working history tools", async (t) => {
  const { settings, client, find } = await server(t, true, false);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "past_find",
    "past_grep",
    "past_read",
    "past_typed",
  ]);
  assert.doesNotMatch(client.getInstructions()!, /what_holds/);
  assert.deepEqual(tools.find((tool) => tool.name === "past_find")!.inputSchema.required, [
    "query",
  ]);
  assert.match(JSON.stringify(await find()), /Choose indigo/);
  await writeFile(join(settings, "off"), "");
  assert.deepEqual(await find(), quiet);
});

test("Antigravity MCP uses each call's root metadata for searches and decisions", async (t) => {
  const { settings, client } = await server(t, false, false);
  await connect(settings, "tree", true);
  const call = (root: string, name: string) =>
    client.callTool({
      name,
      arguments: name === "past_find" ? { query: "indigo" } : {},
      _meta: {
        "antigravity.google/root_conversation_id": root,
      },
    });
  for (const name of ["past_find", "what_holds"]) {
    assert.match(
      JSON.stringify(await call("tree", name)),
      name === "past_find" ? /Choose indigo/ : /View: every project/,
    );
    assert.deepEqual(await call("other", name), quiet);
  }
  const control = await switches(settings);
  await control.apply([{ id: "tree", revision: "1", on: false }], 1);
  assert.deepEqual(await call("tree", "past_find"), quiet);
  assert.deepEqual(await call("tree", "what_holds"), quiet);
});

test("Antigravity MCP shares root access without sharing private permissions", async (t) => {
  const { settings, client, env } = await server(t, false, true, "a");
  await connect(settings, "branch", true);
  await connect(settings, "a", true);
  const memory = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("grant", 2, {
    text: "Inspect gates",
    permission: { all: false, sensitive: false },
  }))
    await memory.add(item);
  await memory.finishChanges();
  const read = async (session?: string) =>
    JSON.stringify(
      await client.callTool({
        name: "what_holds",
        arguments: {},
        _meta: {
          "antigravity.google/root_conversation_id": "a",
          "antigravity.google/conversation_id": session,
        },
      }),
    );
  const direct = await client.callTool({ name: "what_holds", arguments: {} });
  assert.match(JSON.stringify(direct), /Inspect gates/);
  // An undocumented extra field cannot establish a private audience.
  assert.doesNotMatch(await read("a"), /Inspect gates/);
  assert.doesNotMatch(await read("helper"), /Inspect gates/);
  const rootOnly = await read();
  assert.match(rootOnly, /View: every project/);
  assert.doesNotMatch(rootOnly, /Inspect gates/);
});

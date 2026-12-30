import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openRecord } from "../src/open.ts";
import { serveLocal } from "../src/stdio.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("the local session server reads both views over the in-memory transport", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-local-"));
  t.after(() => rm(root, { recursive: true }));
  const env = { GROVEMEMORY_DIR: join(root, "record"), GROVEMEMORY_INDEX_DIR: join(root, "index") };
  const record = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("green", 1, { applies: "everywhere" }))
    await record.add(item);
  await record.finishChanges();

  const [caller, server] = InMemoryTransport.createLinkedPair();
  const close = await serveLocal(server, env);
  const client = new Client({ name: "local-session", version: "1" });
  try {
    await client.connect(caller);
    for (const call of [
      { name: "what_holds", arguments: {} },
      { name: "statement_history", arguments: { id: "green" } },
    ]) {
      const result = await client.callTool(call);
      assert.ok(!result.isError);
      assert.match(JSON.stringify(result.content), /\[green\]/);
    }
  } finally {
    await client.close();
    await close();
  }
});

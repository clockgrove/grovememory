import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openRecord } from "../../src/open.ts";
import { searchModels } from "../../src/search.ts";
import { does, said } from "../helpers/items.ts";
import { testRedactor } from "../helpers/redactor.ts";

test("search_memory answers over stdio from a real index, notes included", async (t) => {
  // Install and verify the models before the first MCP request starts its timeout.
  await searchModels(true);
  const root = await mkdtemp(join(tmpdir(), "memory-"));
  const env = {
    ...(process.env as Record<string, string>),
    GROVEMEMORY_DIR: join(root, "record"),
    GROVEMEMORY_INDEX_DIR: join(root, "index"),
  };
  const items = [
    ...said("hens", 1, { text: "feed the hens at dawn" }),
    ...said("boat", 1, { text: "the rowing boat needs a new coat of varnish" }),
    ...said("later", 3, {
      text: "feed the hens at noon instead",
      ...does("replaces", "hens", "yes"),
    }),
  ];
  for (const { receivedAt: _, ...item } of items) await openRecord(env, testRedactor()).add(item);

  // Saved here and not with add_note, which asks the hosted models for names.
  const text = "The coop latch is broken.";
  const note = { id: "n1", kind: "note", session: "b", basis: "inferred", text } as const;
  await openRecord(env, testRedactor()).add({ ...note, saidAt: new Date().toISOString() });

  const client = new Client({ name: "test", version: "1" });
  t.after(async () => {
    await client.close();
    await rm(root, { recursive: true });
  });
  await client.connect(new StdioClientTransport({ command: "node", args: ["src/stdio.ts"], env }));
  /** The entries of an answer, which come after its head, a blank line between them. */
  const find = async (query: string) => {
    const { content } = await client.callTool({ name: "search_memory", arguments: { query } });
    const [answer] = content as { text: string }[];
    return answer?.text.split("\n\n").slice(1) ?? [];
  };
  const hens = (await find("when do the chickens eat")).join("\n");
  assert.match(hens, /^NOW \[later\].*\nNO LONGER HOLDS: .*\[hens\]/m);
  const [latch] = await find("what is wrong with the chicken house door");
  assert.match(
    latch ?? "",
    /^NOTE, inferred by a session.*\n> The coop latch is broken\.\n.*\n> b/,
  );
});

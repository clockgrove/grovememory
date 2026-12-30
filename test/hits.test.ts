import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openIndex, ScriptedEmbedder } from "@clockgrove/groveindex";
import { FIELDS, toMarkdownDocument } from "../src/hits.ts";
import type { Message } from "../src/items.ts";
import { late } from "./helpers/items.ts";

test("any text is found by its words, whatever it looks like as Markdown", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hits-"));
  const embedder = new ScriptedEmbedder(64, { inputs: ["text"] });
  const index = await openIndex({ backend: "local", dir, fields: FIELDS, embedder });
  t.after(async () => {
    await index.close();
    await rm(dir, { recursive: true });
  });
  const texts = {
    walrus: "---\nid: walrus\n---\n",
    newt: "Look <!-- newt --> here",
    vole: "[x]: http://example.com/vole",
    crane: "\u0000crane",
    ibis: "%PDF-1.7 ibis",
  };
  const documents = Object.entries({ ...texts, empty: "" }).map(([id, text]) => {
    const item: Message = { ...late, id, kind: "message", session: "a", text };
    return toMarkdownDocument({ item, message: item, standings: [] }, text);
  });
  await index.put(documents);
  // The server compares this number with that of the record.
  assert.equal((await index.status()).documents, documents.length);
  for (const word of Object.keys(texts)) {
    const { hits } = await index.find({ words: word, mode: "keyword" });
    assert.deepEqual(
      hits.map(({ id }) => id),
      [word],
    );
  }
});

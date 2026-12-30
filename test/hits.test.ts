import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GroveIndexError, openIndex, ScriptedEmbedder } from "@clockgrove/groveindex";
import { FIELDS, hitsFrom, putTexts, textOf, toMarkdownDocument } from "../src/hits.ts";
import type { Message } from "../src/items.ts";
import { late, said } from "./helpers/items.ts";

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

test("a text that the index refuses leaves the others saved", async (t) => {
  t.mock.method(console, "error", () => {});
  const saved: string[] = [];
  const index = (code: string) => ({
    put: async (documents: string[]) => {
      if (documents.some((text) => text.includes("___"))) throw new GroveIndexError(code, "No.");
      saved.push(...documents);
    },
  });
  const words = ["oak", "___", "ash", "elm"];
  const some = [...hitsFrom(words.flatMap((text, n) => said(text, n + 1, { text })))];
  const refused = await putTexts(index("invalid_input"), some, (_, text) => text);
  const isOdd = ([, hit]: (typeof some)[number]) => textOf(hit).includes("___");
  assert.ok(refused.length > 0);
  assert.deepEqual(refused, some.filter(isOdd));
  assert.deepEqual(
    saved,
    some.filter((one) => !isOdd(one)).map(([, hit]) => textOf(hit)),
  );
  await assert.rejects(putTexts(index("busy"), some, (_, text) => text));
});

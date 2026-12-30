import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openIndex, ScriptedEmbedder } from "@clockgrove/groveindex";
import { openIndex as openOld, ScriptedEmbedder as OldEmbedder } from "@clockgrove/groveindex-1-4";
import { digest, FIELDS, hitsFrom, indexedTexts, textOf, toDocument } from "../src/hits.ts";
import { said } from "./helpers/items.ts";

test("a GroveIndex 1.4.0 index keeps its texts and search order without rebuilding", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "search-upgrade-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { backend: "local", dir, fields: FIELDS } as const;
  const items = [
    ...said("door", 1, { text: "paint the door green" }),
    ...said("roof", 2, { text: "tile the roof red" }),
  ];
  const hits = hitsFrom(items);
  const query = {
    words: "green door",
    limit: 20,
    filter: [{ field: "id", op: "in" as const, value: [...hits.keys()] }],
  };
  const old = await openOld({ ...options, embedder: new OldEmbedder(64, { inputs: ["text"] }) });
  let before: string[];
  try {
    await old.put([...hits.values()].map((hit) => toDocument(hit, textOf(hit))));
    before = (await old.find(query)).hits.map(({ id }) => id);
    assert.equal(before[0], "door");
  } finally {
    await old.close();
  }

  // Read before openSearch can fill a missing index from the record.
  const current = await openIndex({
    ...options,
    embedder: new ScriptedEmbedder(64, { inputs: ["text"] }),
  });
  try {
    assert.deepEqual(
      await indexedTexts(current),
      new Map([...hits].map(([id, hit]) => [id, digest(textOf(hit))])),
    );
    assert.deepEqual(
      (await current.find(query)).hits.map(({ id }) => id),
      before,
    );
  } finally {
    await current.close();
  }
});

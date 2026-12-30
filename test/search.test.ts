import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { openIndex, ScriptedEmbedder } from "@clockgrove/groveindex";
import type { Item } from "../src/items.ts";
import { FIELDS, type Hit } from "../src/hits.ts";
import { type MemorySearch, openSearch } from "../src/search.ts";
import { day, does, late, retract, said } from "./helpers/items.ts";

async function open(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "search-"));
  const embedder = new ScriptedEmbedder(64, { inputs: ["text"] });
  const again = () => openSearch({ GROVEMEMORY_INDEX_DIR: dir }, { embedder });
  t.after(() => rm(dir, { recursive: true }));
  return { dir, embedder, again, index: await again() };
}

// SQLite can open and close its WAL and shared memory even for a read.
async function indexFiles(dir: string) {
  return (await readdir(dir, { recursive: true })).filter(
    (file) => file !== "ledger.db-wal" && file !== "ledger.db-shm",
  );
}

const ids = (hits: Hit[]) => hits.map(({ item }) => item.id);
const green = said("green", 1, { text: "paint the shed door green" });
const blue = said("blue", 3, { text: "paint the shed door blue" });

test("how a hit stands follows the items, with no new indexing", async (t) => {
  const { dir, index } = await open(t);
  const find = async (items: Item[]) => {
    const hits = await index.search(items, "green shed");
    assert.deepEqual(ids(hits).sort(), ["blue", "green", "m-blue", "m-green"]);
    const [decision, message] = ["green", "m-green"].map((id) =>
      hits.find((h) => h.item.id === id),
    );
    assert.equal(decision?.message?.id, "m-green");
    assert.equal(decision?.item.saidAt, day(1));
    return [decision, message].map((hit) => hit?.standings.map(({ state, by }) => [state, by?.id]));
  };
  const items = [...green, ...blue];
  const holds = [["holds", undefined]];
  assert.deepEqual(await find(items), [holds, holds]);
  const files = await indexFiles(dir);
  const replaced = [["replaced", "blue"]];
  const changed = said("blue", 3, {
    text: "paint the shed door blue",
    ...does("replaces", "green", "yes"),
  });
  assert.deepEqual(await find([...green, ...changed]), [replaced, replaced]);
  assert.deepEqual(await indexFiles(dir), files);
  await index.close();
});

test("a short reply is found by what it answered, and any text by its words", async (t) => {
  const { index } = await open(t);
  const base = { ...late, kind: "message", session: "a" } as const;
  const items: Item[] = [
    { ...base, id: "yes", text: "yes", answering: "Shall I oil the hinges?" },
    { ...base, id: "odd", text: "---\nid: walrus\n---\n<b>otter</b>" },
  ];
  const [reply] = await index.search(items, "hinges", { limit: 1 });
  assert.deepEqual(reply?.item, items[0]);
  for (const word of ["walrus", "otter"])
    assert.deepEqual(ids(await index.search(items, word, { limit: 1 })), ["odd"]);
  // A message quotes what another need not hold, and a pasted one does so hundreds of times.
  const pasted = `hinges ${'"gate":"shut",'.repeat(400)}`;
  assert.equal((await index.search(items, pasted)).length, 2);
  await index.close();
});

test("a text that begins as a file of another type does is found by its words", async (t) => {
  const { index } = await open(t);
  const items = [...green, ...said("pdf", 1, { text: "%PDF-1.7 is on the hinges" })];
  assert.deepEqual(ids(await index.search(items, "hinges", { limit: 1 })), ["pdf"]);
  await index.close();
});

test("new items are added, retracted ones are left out, and a rebuild finds the same", async (t) => {
  const { dir, again, index } = await open(t);
  await index.search(green, "shed");
  const items = [...green, ...blue];
  assert.deepEqual(ids(await index.search(items, "blue shed", { limit: 2 })).sort(), [
    "blue",
    "m-blue",
  ]);
  const found = await index.search(items, "shed door green");
  const kept = [...items, retract("blue")];
  const left = await index.search(kept, "blue shed", { limit: 3 });
  assert.deepEqual(ids(left).sort(), ["green", "m-blue", "m-green"]);
  await index.close();

  await rm(dir, { recursive: true });
  const rebuilt = await again();
  assert.deepEqual(await rebuilt.search(items, "shed door green"), found);
  await rebuilt.close();
});

test("the same words over the same items give the same hits in the same order", async (t) => {
  const { dir, again, index } = await open(t);
  // Several sessions are told the same, so some are as near as each other.
  const items = Array.from({ length: 20 }, (_, n) =>
    said(`yes${n}`, 1, { text: n % 2 ? "yes, paint it" : "yes, paint the shed" }),
  ).flat();
  const find = async (from: MemorySearch, among: Item[]) =>
    ids(await from.search(among, "paint", { limit: 5 }));
  const found = await find(index, items);
  assert.equal(found.length, 5);
  assert.deepEqual(await find(index, items), found);
  await index.close();

  await rm(dir, { recursive: true });
  const rebuilt = await again();
  assert.deepEqual(await find(rebuilt, items.toReversed()), found);
  await rebuilt.close();
});

test("a note is found as a session's own, with no state, until it is taken back", async (t) => {
  const { index } = await open(t);
  const note: Item = {
    ...late,
    id: "n",
    kind: "note",
    session: "b",
    basis: "inferred",
    text: "shed",
  };
  const [hit] = await index.search([...green, note], "shed", { limit: 1 });
  assert.deepEqual(hit, { item: note, standings: [] });
  assert.deepEqual(ids(await index.search([...green, note, retract("n")], "shed", { limit: 1 })), [
    "green",
  ]);
  await index.close();
});

test("the index's folder must be named in full", async () => {
  await assert.rejects(openSearch({}), /GROVEMEMORY_INDEX_DIR/);
});

test("the number asked for is filled from what is kept, however near the rest is", async (t) => {
  const { index } = await open(t);
  const items = [...said("far", 1, { text: "green gate beside the long wall" })];
  for (let n = 0; n < 30; n++) items.push(...said(`near${n}`, 1, { text: "green shed" }));
  const find = (limit: number, part: string) =>
    index.search(items, "green shed", { limit, keep: (id) => id.includes(part) });
  assert.deepEqual(ids(await find(2, "far")).sort(), ["far", "m-far"]);
  assert.equal((await find(20, "near")).length, 20);
  assert.deepEqual(await find(20, "none"), []);
  await index.close();
});

test("only an item whose text was redacted again is indexed again", async (t) => {
  const { dir, again, index } = await open(t);
  const [message] = green as [Item];
  await index.search([message], "shed");
  await index.close();
  const next = await again();
  const files = await indexFiles(dir);
  await next.search([message], "shed");
  assert.deepEqual(await indexFiles(dir), files);
  await next.search([{ ...message, text: "paint [person:3fa9c1d2e0]" }], "shed");
  assert.notDeepEqual(await indexFiles(dir), files);
  await next.close();
});

test("what the record has no more is taken out of the index by the next search", async (t) => {
  const { dir, embedder, index } = await open(t);
  await index.search([...green, ...blue], "shed");
  await index.search(green, "shed");
  await index.close();
  const itself = await openIndex({ backend: "local", dir, fields: FIELDS, embedder });
  assert.equal((await itself.status()).documents, 2);
  await itself.close();
});

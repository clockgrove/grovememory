import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openRecord } from "../../src/open.ts";
import { openSearch } from "../../src/search.ts";
import { does, said } from "../helpers/items.ts";
import { testRedactor } from "../helpers/redactor.ts";

test("a real index finds by meaning, and one rebuilt from the record finds the same", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-"));
  t.after(() => rm(root, { recursive: true }));
  const env = {
    ...process.env,
    GROVEMEMORY_DIR: join(root, "record"),
    GROVEMEMORY_INDEX_DIR: join(root, "index"),
  };
  const items = [
    ...said("hens", 1, { text: "feed the hens at dawn" }),
    ...said("boat", 1, { text: "the rowing boat needs a new coat of varnish" }),
    ...said("roses", 2, { text: "prune the roses before the first frost" }),
    ...said("later", 3, {
      text: "feed the hens at noon instead",
      ...does("replaces", "hens", "yes"),
    }),
  ];
  for (const { receivedAt: _, ...item } of items) await openRecord(env, testRedactor()).add(item);

  const query = async (words: string) => {
    const memory = await openSearch(env);
    const hits = await memory.search(await openRecord(env).items(), words);
    await memory.close();
    return hits;
  };
  const [cold] = await query("cold weather gardening");
  assert.equal(cold?.message?.id, "m-roses");
  const poultry = await query("when do the chickens eat");
  const hens = poultry.find(({ item }) => item.id === "hens");
  const [now] = hens?.standings ?? [];
  assert.deepEqual([now?.state, now?.by?.id], ["replaced", "later"]);

  await rm(env.GROVEMEMORY_INDEX_DIR, { recursive: true });
  assert.deepEqual(await query("when do the chickens eat"), poultry);
});

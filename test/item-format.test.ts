import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fromMarkdown, Item, toMarkdown } from "../src/items.ts";

test("each item kind reads and writes its checked-in bytes", async () => {
  const folder = join(import.meta.dirname, "fixtures/items");
  const files = await readdir(folder);
  assert.deepEqual(files.sort(), Item.options.map(({ shape }) => `${shape.kind.value}.md`).sort());
  for (const file of files) {
    const bytes = await readFile(join(folder, file));
    const item = fromMarkdown(bytes.toString());
    assert.equal(file, `${item.kind}.md`);
    assert.deepEqual(Buffer.from(toMarkdown(item)), bytes, file);
  }
});

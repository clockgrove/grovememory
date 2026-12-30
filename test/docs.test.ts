import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

test("the documentation map lists every page once", async () => {
  const docs = join(import.meta.dirname, "..", "docs");
  const map = await readFile(join(docs, "README.md"), "utf8");
  const links = Array.from(map.matchAll(/^- \[.+?\]\(([^)#]+\.md)\)/gm), (match) => match[1]);
  const pages = (await readdir(docs)).filter(
    (page) => page.endsWith(".md") && page !== "README.md",
  );
  assert.deepEqual(links.sort(), pages.sort());
});

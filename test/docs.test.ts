import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

test("the README lists every documentation page once in alphabetical order", async () => {
  const readme = await readFile(join(import.meta.dirname, "..", "README.md"), "utf8");
  const docs = readme.split(/^## Documentation$/m)[1]?.split(/^## /m)[0] ?? "";
  const links = Array.from(
    docs.matchAll(/^- \[.+?\]\(docs\/([^)]+\.md)(?:#[^)]+)?\)/gm),
    (match) => match[1],
  );
  const pages = await readdir(join(import.meta.dirname, "..", "docs"));
  assert.deepEqual(
    links,
    pages
      .filter((page) => page.endsWith(".md"))
      .sort((a, b) => a.localeCompare(b, "en", { ignorePunctuation: true })),
  );
});

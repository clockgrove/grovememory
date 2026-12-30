import assert from "node:assert/strict";
import { glob, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

test("user pages use installed GroveMemory commands", async () => {
  const cwd = join(import.meta.dirname, "..");
  for await (const page of glob(["README.md", "docs/**/*.md", "skills/**/*.md"], { cwd })) {
    assert.doesNotMatch(
      await readFile(join(cwd, page), "utf8"),
      /\bnode\s+(?:\.\/)?(?:src\/|scripts\/index-log\.ts)/,
      page,
    );
  }
});

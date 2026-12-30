import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the public npm tarball holds nothing that is not a file of the repository", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tarball-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Release checks the same archive that both runners install and npm publishes.
  let archive = process.env.GROVEMEMORY_TARBALL;
  if (!archive) {
    const name = execFileSync("npm", ["pack", "--silent", "--pack-destination", root], {
      encoding: "utf8",
    }).trim();
    archive = join(root, name);
  }
  const files = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trimEnd().split("\n");
  // What is packed was reviewed as a file of the repository, so a stray local file cannot go out.
  const tracked = new Set(
    execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .map((file) => file.replace(/\.ts$/, ".js")),
  );
  const packed = files.map((file) => file.replace(/^package\/(dist\/)?/, ""));
  assert.deepEqual(
    packed.filter((file) => !tracked.has(file)),
    [],
  );
  for (const file of packed) assert.doesNotMatch(file, /made-up|page-local|^(test|evals|docs)\//);
  const manifest = JSON.parse(
    execFileSync("tar", ["-xOzf", archive, "package/package.json"], { encoding: "utf8" }),
  );
  assert.ok(!("private" in manifest));
  assert.equal(manifest.publishConfig.access, "public");
});

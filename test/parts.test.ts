import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseAllDocuments } from "yaml";
import pkg from "../package.json" with { type: "json" };

test("private npm projects match the checkout and pin every tarball by integrity", async () => {
  // pnpm can put its own package manager lock before the workspace lock.
  const workspace = parseAllDocuments(await readFile("pnpm-lock.yaml", "utf8")).find((doc) =>
    doc.hasIn(["importers", ".", "dependencies"]),
  );
  assert.ok(workspace);
  const checkout = workspace.toJS().packages;
  const { devDependencies: dev } = pkg;
  const decisions = {
    ...pkg.dependencies,
    "@clockgrove/groveindex": dev["@clockgrove/groveindex"],
  };
  const deploy = { ...decisions, cloudflare: dev.cloudflare, wrangler: dev.wrangler };
  for (const [part, dependencies] of Object.entries({ decisions, deploy })) {
    const read = async (name: string) =>
      JSON.parse(await readFile("parts/" + part + "/" + name + ".json", "utf8"));
    assert.deepEqual((await read("package")).dependencies, dependencies);
    const { packages } = await read("package-lock");
    assert.deepEqual(packages[""].dependencies, dependencies);
    for (const path of Object.keys(packages)) {
      // A bundled package comes inside its parent's tarball, which is checked.
      if (!path || packages[path].inBundle) continue;
      const name = path.split("node_modules/").at(-1);
      const key = name + "@" + packages[path].version;
      assert.equal(
        checkout[key]?.resolution.integrity,
        packages[path].integrity,
        part + ": " + key,
      );
      assert.match(packages[path].resolved, /^https:\/\/registry\.npmjs\.org\//);
      assert.match(packages[path].integrity, /^sha512-/);
    }
  }
});

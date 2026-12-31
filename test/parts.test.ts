import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pkg from "../package.json" with { type: "json" };

test("private npm projects match the checkout and pin every tarball by integrity", async () => {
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
      if (!path) continue;
      assert.match(packages[path].resolved, /^https:\/\/registry\.npmjs\.org\//);
      assert.match(packages[path].integrity, /^sha512-/);
    }
  }
});

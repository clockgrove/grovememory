import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../.claude-plugin/plugin.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { VERSION } from "../src/version.ts";

test("the program version matches the npm package", () => {
  assert.equal(VERSION, pkg.version);
  assert.equal(plugin.version, pkg.version);
});

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import market from "../.claude-plugin/marketplace.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };

test("the Copilot manifest points to all three shared skills at the package version", () => {
  const { source, name } = market.plugins[0]!;
  const plugin = JSON.parse(readFileSync(join(source, "plugin.json"), "utf8"));
  assert.equal(plugin.name, name);
  assert.equal(plugin.version, pkg.version);
  const folder = join(source, plugin.skills);
  const skills = readdirSync(folder).sort();
  assert.deepEqual(skills, ["grovememory", "grovememory-doctor", "grovememory-setup"]);
  for (const skill of skills) {
    const text = readFileSync(join(folder, skill, "SKILL.md"), "utf8");
    assert.ok(text.includes(`name: ${skill}\n`));
    assert.ok(readFileSync(join(folder, skill, "reference.md"), "utf8").includes("grovememory "));
  }
});

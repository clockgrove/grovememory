import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import market from "../.claude-plugin/marketplace.json" with { type: "json" };
import claude from "../.claude-plugin/plugin.json" with { type: "json" };
import codex from "../.codex-plugin/plugin.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };

test("Codex marketplace installs the three shared skills without Claude plugin hooks", () => {
  const { source, name } = market.plugins[0]!;
  const plugin = JSON.parse(readFileSync(join(source, ".codex-plugin/plugin.json"), "utf8"));
  assert.equal(plugin.name, name);
  assert.equal(plugin.version, pkg.version);
  // An empty list makes Codex load the hooks for Claude Code.
  assert.deepEqual(plugin.hooks, {});
  const folder = join(source, plugin.skills);
  const skills = readdirSync(folder).sort();
  assert.deepEqual(skills, ["grovememory", "grovememory-doctor", "grovememory-setup"]);
  for (const skill of skills) {
    const text = readFileSync(join(folder, skill, "SKILL.md"), "utf8");
    assert.ok(text.includes(`name: ${skill}\n`));
    assert.ok(readFileSync(join(folder, skill, "reference.md"), "utf8").includes("grovememory "));
  }
});

test("marketplace and plugin descriptions name both agents", () => {
  for (const { description } of [market.metadata, market.plugins[0]!, claude, codex]) {
    assert.match(description, /Codex/);
    assert.match(description, /Claude Code/);
  }
});

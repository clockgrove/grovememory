import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { home } from "./helpers/setup.ts";

async function installation(t: TestContext) {
  const h = await home(t, false);
  const folder = join(h.root, ".gemini");
  await mkdir(join(folder, "config"), { recursive: true });
  await mkdir(join(folder, "antigravity-cli/brain"), { recursive: true });
  return {
    ...h,
    mcp: join(folder, "config/mcp_config.json"),
    file: join(folder, "antigravity-cli/settings.json"),
  };
}
const read = (file: string) => readFile(file, "utf8").then(JSON.parse);
const write = (file: string, data: unknown) => writeFile(file, JSON.stringify(data));

test("Antigravity setup checks and repairs the managed stdio server beside other servers", async (t) => {
  const h = await installation(t);
  const other = { mcpServers: { lantern: { command: "lantern" } }, extra: true };
  await write(h.mcp, other);
  assert.match(h.cli(["setup", "--search-only"]), /Antigravity MCP OK/);
  const installed = await read(h.mcp);
  const server = installed.mcpServers.grovememory;
  assert.equal(server.command, process.execPath);
  assert.deepEqual(server.args, [resolve("src/grovememory.ts"), "stdio"]);
  assert.equal(server.env.GROVEMEMORY_CONFIG_DIR, h.settings);
  assert.equal(server.env.GROVEMEMORY_DIR, h.env.GROVEMEMORY_DIR);
  assert.equal(server.env.GROVEMEMORY_ANTIGRAVITY_MANAGED, "1");
  assert.deepEqual(installed.mcpServers.lantern, other.mcpServers.lantern);
  // A hook-only installation already has its start command.
  await write(h.mcp, other);
  assert.match(h.cli(["setup", "--check"], 1), /Antigravity MCP is missing or invalid/);
  h.cli(["setup", "--search-only"]);
  assert.deepEqual(await read(h.mcp), installed);
  const stale = structuredClone(installed);
  stale.mcpServers.grovememory.args = ["old"];
  await write(h.mcp, stale);
  assert.match(h.cli(["setup", "--check"], 1), /Antigravity MCP is missing or invalid/);
  assert.deepEqual(await read(h.mcp), stale);
  h.cli(["setup", "--search-only"]);
  assert.deepEqual(await read(h.mcp), installed);
  assert.match(h.cli(["setup", "--check"]), /Antigravity MCP OK/);
  h.cli(["uninstall"]);
  assert.deepEqual(await read(h.mcp), other);
});

test("Antigravity setup and uninstall leave an unrelated same-name server alone", async (t) => {
  const h = await installation(t);
  const other = { mcpServers: { grovememory: { command: "lantern" } } };
  await write(h.mcp, other);
  const out = h.cli(["setup", "--search-only"]);
  assert.match(out, /Another server is named grovememory/);
  assert.match(out, /Feeder service OK/);
  assert.match(h.cli(["setup", "--check"], 1), /Antigravity MCP is missing or invalid/);
  h.cli(["uninstall"]);
  assert.deepEqual(await read(h.mcp), other);
});

test("Antigravity setup asks once for missing search rules and removes only accepted additions", async (t) => {
  const h = await installation(t);
  const original = {
    permissions: { allow: ["other", "mcp(grovememory/past_read)"], deny: ["keep"] },
    theme: "night",
  };
  await write(h.file, original);
  h.cli(["setup", "--search-only"]);
  assert.deepEqual(await read(h.file), original);
  const setup = (answer: string) => h.setup("search\n" + answer + "\n", 0, false, true);
  const declined = setup("no");
  assert.deepEqual(await read(h.file), original);
  const accepted = setup("yes");
  const added = [
    "mcp(grovememory/past_find)",
    "mcp(grovememory/past_grep)",
    "mcp(grovememory/past_typed)",
  ];
  for (const out of [declined, accepted]) {
    assert.equal(out.match(/May Antigravity CLI search/g)?.length, 1);
    assert.ok(out.includes(added.join("\n")));
    assert.doesNotMatch(out, /add_note/);
  }
  assert.deepEqual(await read(h.file), {
    ...original,
    permissions: { ...original.permissions, allow: [...original.permissions.allow, ...added] },
  });
  assert.doesNotMatch(setup(""), /May Antigravity CLI search/);
  h.cli(["uninstall"]);
  assert.deepEqual(await read(h.file), original);
});

test("unknown setup option prints a one-line diagnostic and usage", async (t) => {
  const h = await home(t, false);
  assert.equal(
    h.cli(["setup", "--mystery"], 1),
    "Unknown option '--mystery'\nUsage: grovememory setup [--check | --search-only [--turn-off-decisions]] [--no-rerank]\n",
  );
});

test("Antigravity empty files and unused permissions do not interrupt setup", async (t) => {
  const h = await installation(t);
  await writeFile(h.mcp, "  \n");
  await writeFile(h.file, "{");
  assert.match(h.cli(["setup", "--search-only"]), /Antigravity MCP OK/);
  assert.equal(await readFile(h.file, "utf8"), "{");
  await writeFile(h.file, "");
  assert.match(h.setup("search\nyes\n", 0, false, true), /May Antigravity CLI search/);
  assert.equal((await read(h.file)).permissions.allow.length, 4);
  await writeFile(h.mcp, "");
  h.cli(["uninstall"]);
  assert.equal(await readFile(h.mcp, "utf8"), "");
});

test("Antigravity mode changes prompt a restart even with unchanged hooks and server", async (t) => {
  const h = await home(t);
  await mkdir(join(h.root, ".gemini/antigravity-cli/brain"), { recursive: true });
  h.cli(["setup", "--search-only"]);
  assert.doesNotMatch(h.cli(["setup", "--search-only"]), /Quit and reopen/);
  assert.match(h.setup("made-up-value\neverything\n2\ny\nn\n"), /Quit and reopen every agent/);
  assert.match(
    h.cli(["setup", "--search-only", "--turn-off-decisions"]),
    /Quit and reopen every agent/,
  );
});

test("Antigravity installs the hook even when optional rules are malformed", async (t) => {
  const h = await installation(t);
  const invalid = { permissions: { allow: "other" } };
  await write(h.file, invalid);
  const out = h.setup("search\n", 0, false, true);
  assert.match(out, /Antigravity MCP OK/);
  assert.match(out, /Antigravity hook OK/);
  assert.match(out, /Skipping optional Antigravity search rules/);
  assert.deepEqual(await read(h.file), invalid);
  assert.equal((await read(h.mcp)).mcpServers.grovememory.command, process.execPath);
  await write(h.file, {});
  assert.match(h.cli(["setup", "--check"]), /Antigravity hook OK/);
});

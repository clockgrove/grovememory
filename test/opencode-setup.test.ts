import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { parse } from "jsonc-parser";
import { home } from "./helpers/setup.ts";

async function installation(t: TestContext) {
  const h = await home(t, false);
  const root = join(h.root, ".local/share/opencode");
  await mkdir(root, { recursive: true });
  using db = new DatabaseSync(join(root, "opencode.db"));
  db.exec(`
    CREATE TABLE session(id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT, data TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT, time_created INTEGER, time_updated INTEGER);
  `);
  return { ...h, folder: join(h.root, ".config/opencode") };
}

const install = ["setup", "--search-only", "--no-rerank"];

test("OpenCode alone gets local search instructions without any startup code or plugin", async (t) => {
  const h = await installation(t);
  assert.match(h.cli(install), /OpenCode instructions OK/);
  assert.match(await readFile(h.unit, "utf8"), /\.local\/share\/opencode/);
  assert.deepEqual(await readdir(h.folder), ["opencode.json"]);
  const file = join(h.folder, "opencode.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  const [path] = config.instructions;
  assert.deepEqual(config, { instructions: [join(h.settings, "opencode.md")] });
  const help = await readFile(path, "utf8");
  for (const name of ["past_find", "past_grep", "past_typed", "past_read"])
    assert.ok(help.includes("grovememory session " + name));
  assert.doesNotMatch(help, /what_holds|add_note/);
  await rm(path);
  assert.match(h.cli(["setup", "--check"], 1), /OpenCode instructions are missing/);
  await assert.rejects(readFile(path), { code: "ENOENT" });
  h.cli(install);
  assert.match(h.cli(["setup", "--check"]), /OpenCode instructions OK/);
  h.cli(["uninstall"]);
  await assert.rejects(readFile(path), { code: "ENOENT" });
  await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("OpenCode keeps JSONC comments, other instructions and later edits", async (t) => {
  const h = await installation(t);
  await mkdir(h.folder, { recursive: true });
  const file = join(h.folder, "opencode.jsonc");
  const original = `{ // theme
    "theme":"night", "instructions": [/* keep */"local.md", // more
    ],
  }`;
  await writeFile(file, original);
  h.cli(install);
  h.cli(install);
  const text = await readFile(file, "utf8");
  assert.deepEqual(parse(text), {
    theme: "night",
    instructions: [join(h.settings, "opencode.md"), "local.md"],
  });
  await writeFile(file, text.replace("night", "day"));
  h.cli(["uninstall"]);
  assert.equal(await readFile(file, "utf8"), original.replace("night", "day"));
});

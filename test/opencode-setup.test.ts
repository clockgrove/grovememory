import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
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

test("Pi and OpenCode can be installed, checked and removed together", async (t) => {
  const h = await installation(t);
  const agent = join(h.root, ".pi", "agent");
  await mkdir(agent, { recursive: true });
  h.cli(install);
  const check = h.cli(["setup", "--check"]);
  assert.match(check, /OpenCode instructions OK/);
  assert.match(check, /Pi search extension OK/);
  h.cli(["uninstall"]);
  for (const file of [join(agent, "extensions/grovememory.ts"), join(h.settings, "opencode.md")])
    await assert.rejects(readFile(file), { code: "ENOENT" });
});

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

test("OpenCode, Pi and Pi Roam get search instructions and stay out of the decisions preview", async (t) => {
  const h = await installation(t);
  await mkdir(join(h.root, ".pi", "agent"), { recursive: true });
  const pis =
    process.platform === "darwin" ? "Library/Application Support/Pi/pis" : ".local/share/pi/pis";
  await mkdir(join(h.root, pis, "orchard"), { recursive: true });
  const project = join(h.logs, "garden");
  await mkdir(project, { recursive: true });
  await writeFile(
    join(project, "gate.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "seed",
      sessionId: "gate",
      isSidechain: false,
      timestamp: "2021-02-03T09:00:00.000Z",
      origin: { kind: "human" },
      message: { role: "user", content: "Check the nest." },
    }) + "\n",
  );
  const out = h.setup("made-up\neverything\n3\n");
  assert.match(out, /Everything - 1 new messages/);
  assert.match(out, /Pi search extension OK/);
  assert.match(out, /Pi Roam search block OK/);
  assert.match(out, /OpenCode instructions OK/);
  assert.match(await readFile(h.unit, "utf8"), /\.local\/share\/opencode/);
});

test("OpenCode extends JSON instructions when JSONC only sets the theme", async (t) => {
  const h = await installation(t);
  await mkdir(h.folder, { recursive: true });
  const json = join(h.folder, "opencode.json");
  const jsonc = json + "c";
  const theme = '{/* keep */"theme":"night"}';
  const original = '{"instructions":["local.md"]}';
  await writeFile(json, original);
  await writeFile(jsonc, theme);
  h.cli(install);
  assert.deepEqual(JSON.parse(await readFile(json, "utf8")).instructions, [
    join(h.settings, "opencode.md"),
    "local.md",
  ]);
  assert.equal(await readFile(jsonc, "utf8"), theme);
  assert.match(h.cli(["setup", "--check"]), /OpenCode instructions OK/);
  h.cli(["uninstall"]);
  assert.equal(await readFile(json, "utf8"), original);
  assert.equal(await readFile(jsonc, "utf8"), theme);
});

test("OpenCode setup follows a new JSONC instructions list", async (t) => {
  const h = await installation(t);
  const json = join(h.folder, "opencode.json");
  const jsonc = json + "c";
  const original = '{/* keep */"instructions":["mine.md"]}';
  h.cli(install);
  await writeFile(json, (await readFile(json, "utf8")).replace("{", '{"theme":"night",'));
  await writeFile(jsonc, original);
  assert.match(h.cli(["setup", "--check"], 1), /OpenCode instructions are missing/);
  assert.match(h.cli(install), /OpenCode instructions OK/);
  assert.deepEqual(JSON.parse(await readFile(json, "utf8")), { theme: "night" });
  assert.deepEqual(parse(await readFile(jsonc, "utf8")).instructions, [
    join(h.settings, "opencode.md"),
    "mine.md",
  ]);
  assert.match(h.cli(["setup", "--check"]), /OpenCode instructions OK/);
  h.cli(["uninstall"]);
  assert.equal(await readFile(jsonc, "utf8"), original);
});

test("OpenCode setup follows settings renamed from JSONC to JSON", async (t) => {
  const h = await installation(t);
  await mkdir(h.folder, { recursive: true });
  const json = join(h.folder, "opencode.json");
  const original = '{"theme":"night"}';
  await writeFile(json + "c", original);
  h.cli(install);
  await rename(json + "c", json);
  const installed = await readFile(json, "utf8");
  assert.match(h.cli(["setup", "--check"]), /OpenCode instructions OK/);
  assert.match(h.cli(install), /OpenCode instructions OK/);
  assert.equal(await readFile(json, "utf8"), installed);
  h.cli(["uninstall"]);
  assert.equal(await readFile(json, "utf8"), original);
});

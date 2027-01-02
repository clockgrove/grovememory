import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { home } from "./helpers/setup.ts";

test("Pi Roam data alone enables search and setup preserves the owner's instructions", async (t) => {
  const h = await home(t, false);
  const data = join(h.root, "alternate-data");
  Object.assign(h.env, { XDG_DATA_HOME: data });
  const pis =
    process.platform === "darwin"
      ? join(h.root, "Library/Application Support/Pi/pis")
      : join(data, "pi/pis");
  await mkdir(join(pis, "orchard"), { recursive: true });
  const folder = join(h.root, ".config/pi");
  await mkdir(folder, { recursive: true });
  const file = join(folder, "AGENTS.md");
  const original = "# Notes\r\nKeep this line";
  await writeFile(file, original);
  await chmod(file, 0o664);
  const setup = () => h.cli(["setup", "--search-only"]);
  assert.match(setup(), /Pi Roam search block OK/);
  const service = await readFile(h.unit, "utf8");
  assert.match(service, /XDG_DATA_HOME/);
  assert.match(service, /alternate-data/);
  assert.doesNotMatch(service, /\/pis/);
  const text = await readFile(file, "utf8");
  assert.ok(text.startsWith(original));
  for (const name of ["past_find", "past_read", "past_typed", "past_grep"])
    assert.ok(text.includes("GROVEMEMORY_PI_ROAM=1 grovememory session " + name));
  assert.equal((await stat(file)).mode & 0o022, 0);
  setup();
  assert.equal(await readFile(file, "utf8"), text);
  assert.match(h.cli(["setup", "--check"]), /Pi Roam search block OK/);
  const previous = text
    .replaceAll("GROVEMEMORY_PI_ROAM=1 ", "")
    .replace(
      "Pi Roam has search only, even when decisions are on. Search local sessions from the shell.",
      "In GroveMemory search-only mode, search local sessions from the shell.",
    );
  await writeFile(file, previous);
  assert.match(h.cli(["setup", "--check"], 1), /Pi Roam search block is missing or invalid/);
  setup();
  assert.equal(await readFile(file, "utf8"), text);
  await writeFile(file, original);
  assert.match(h.cli(["setup", "--check"], 1), /Pi Roam search block is missing or invalid/);
  assert.equal(await readFile(file, "utf8"), original);
  setup();
  await writeFile(file, text + "More notes\n");
  h.cli(["uninstall"]);
  assert.equal(await readFile(file, "utf8"), original + "More notes\n");
});

test("Pi Roam binary alone gets a private instructions file without creating data", async (t) => {
  const h = await home(t, false);
  await writeFile(join(h.root, "pi-roam"), '#!/bin/sh\ntest "$1" = --version\n', { mode: 0o700 });
  const file = join(h.root, ".config/pi/AGENTS.md");
  h.cli(["setup", "--search-only"]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await assert.rejects(
    stat(
      join(
        h.root,
        process.platform === "darwin" ? "Library/Application Support/Pi" : ".local/share/pi",
      ),
    ),
    { code: "ENOENT" },
  );
  h.cli(["uninstall"]);
  await assert.rejects(stat(file), { code: "ENOENT" });
});

test("setup and uninstall leave an edited Pi Roam block for the owner to review", async (t) => {
  const h = await home(t);
  await writeFile(join(h.root, "pi-roam"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const file = join(h.root, ".config/pi/AGENTS.md");
  h.cli(["setup", "--search-only"]);
  const edited = (await readFile(file, "utf8")).replace("past_find", "my own words");
  await writeFile(file, edited);
  for (const args of [["setup", "--check"], ["setup", "--search-only"], ["uninstall"]]) {
    assert.match(h.cli(args, 1), /edited GroveMemory block/);
    assert.equal(await readFile(file, "utf8"), edited);
  }
});

test("Pi Roam alone requires search only before decisions setup asks for a key", async (t) => {
  const h = await home(t, false);
  await writeFile(join(h.root, "pi-roam"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const out = h.setup("decisions\n", 1, false, true);
  assert.match(out, /Pi Roam has search only.*grovememory setup --search-only/);
  assert.doesNotMatch(out, /Models key|fetch models/);
  await assert.rejects(stat(h.unit), { code: "ENOENT" });
  h.cli(["setup", "--search-only"]);
  assert.match(h.cli(["setup", "--check"]), /Pi Roam search block OK/);
});

test("Pi Roam preserves a linked instructions file through setup and uninstall", async (t) => {
  const h = await home(t, false);
  await writeFile(join(h.root, "pi-roam"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const file = join(h.root, ".config/pi/AGENTS.md");
  const target = join(h.root, "notes");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(target, "Keep these notes.");
  await symlink("../../notes", file);
  h.cli(["setup", "--search-only"]);
  assert.match(await readFile(target, "utf8"), /past_find/);
  assert.match(h.cli(["setup", "--check"]), /Pi Roam search block OK/);
  h.cli(["uninstall"]);
  assert.equal(await readlink(file), "../../notes");
  assert.equal(await readFile(target, "utf8"), "Keep these notes.");
  h.cli(["uninstall"]);
});

test("Pi Roam commands carry custom settings into a fresh shell", async (t) => {
  const h = await home(t, false);
  await writeFile(join(h.root, "pi-roam"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const settings = join(h.root, "other settings");
  h.env.GROVEMEMORY_CONFIG_DIR = settings;
  h.cli(["setup", "--search-only"]);
  const file = join(h.root, ".config/pi/AGENTS.md");
  const text = await readFile(file, "utf8");
  const commands = [...text.matchAll(/^- `([^`]+)`/gm)];
  assert.equal(commands.length, 4);
  for (const [, command] of commands) {
    const output = execFileSync(
      "/bin/sh",
      [
        "-c",
        'grovememory() { echo "$GROVEMEMORY_PI_ROAM $GROVEMEMORY_CONFIG_DIR $1 $2"; }\n' + command,
      ],
      { env: {}, encoding: "utf8" },
    );
    assert.equal(output.trim(), "1 " + settings + " session " + command!.match(/past_\w+/)![0]);
  }
  assert.match(h.cli(["setup", "--check"]), /Pi Roam search block OK/);
  h.cli(["uninstall"]);
  await assert.rejects(stat(file), { code: "ENOENT" });
});

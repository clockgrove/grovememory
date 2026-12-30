import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setInterval } from "node:timers/promises";
import { onlyFeeder } from "../../src/feed.ts";

test("the command runs until it is told to end, and not beside another", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "feed-"));
  const folder = (name: string) => join(root, name);
  for (const name of ["logs", "settings", "usage"]) await mkdir(folder(name));
  await writeFile(join(folder("logs"), "a.jsonl"), ""); // no message, so no model is asked
  const env = {
    ...process.env,
    HOME: root,
    GROVEMEMORY_DIR: folder("record"),
    GROVEMEMORY_CONFIG_DIR: folder("settings"),
    GROVEMEMORY_INDEX_DIR: folder("index"),
    GROVEMEMORY_USAGE_DIR: folder("usage"),
    AI_GATEWAY_API_KEY: "none",
  };
  const start = () =>
    spawn("node", ["src/feed.ts", "--all", folder("logs")], { env, stdio: "ignore" });

  const other = onlyFeeder(folder("record"));
  assert.deepEqual(await once(start(), "exit"), [1, null]);
  other?.release();

  const feeder = start();
  t.after(async () => {
    feeder.kill("SIGKILL");
    await rm(root, { recursive: true });
  });
  // A directory event can be delivered for the creation of usage itself on macOS.
  for await (const _ of setInterval(50)) {
    assert.equal(feeder.exitCode, null);
    assert.equal(feeder.signalCode, null);
    const files = await readdir(folder("usage"), { recursive: true });
    if (files.some((name) => name.endsWith("/feeder.ndjson"))) break;
  }
  feeder.kill("SIGTERM");
  assert.deepEqual(await once(feeder, "exit"), [0, null]);
});

test("setup 4 the native service parser accepts the generated definition", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "feeder % -"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mac = process.platform === "darwin";
  const unit = join(root, mac ? "feeder.plist" : "grovememory.service");
  const env = { HOME: root, TMPDIR: root, PATH: process.env.PATH };
  const generated = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import {definition} from "./src/service.ts";process.stdout.write(definition("all",2))',
    ],
    { env, encoding: "utf8" },
  );
  assert.equal(generated.status, 0, generated.stderr);
  await writeFile(unit, generated.stdout);
  const parsed = mac
    ? spawnSync("plutil", ["-lint", unit], { env, encoding: "utf8" })
    : spawnSync("systemd-analyze", ["verify", "--man=no", unit], { env, encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr || parsed.error?.message);
});

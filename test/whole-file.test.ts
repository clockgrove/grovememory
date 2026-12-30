import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { draftOf, writeWhole } from "../src/whole-file.ts";

test("a draft waits for delivery and a competing creation leaves the original intact", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "whole-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "news");
  await writeWhole(file, "first");
  const pending = await draftOf(file, "second", { deferred: true });
  assert.equal(await (await draftOf(file, "third")).create(), false);
  assert.equal(await readFile(file, "utf8"), "first");
  await pending.replace();
  assert.equal(await readFile(file, "utf8"), "second");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(folder), ["news"]);
});

test("a verified partial download takes its final name without leaving another copy", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "download-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "layer");
  const part = file + ".part";
  await writeFile(part, "complete");
  await writeWhole(file, { part });
  assert.equal(await readFile(file, "utf8"), "complete");
  assert.deepEqual(await readdir(folder), ["layer"]);
});

import assert from "node:assert/strict";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ScriptedEmbedder } from "@clockgrove/groveindex";
import { onlyFeeder } from "../src/feed.ts";
import { openRecord } from "../src/open.ts";
import { openUsage } from "../src/open-usage.ts";
import { Ready } from "../src/ready.ts";
import { openSearch } from "../src/search.ts";
import { LocalFolder } from "../src/storage.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

function inspect(path: string, widen = false) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return;
  const mode = info.isDirectory() ? 0o700 : 0o600;
  assert.equal(info.mode & 0o777, mode, path);
  if (widen) chmodSync(path, mode | 0o055);
  if (info.isDirectory()) for (const child of readdirSync(path)) inspect(join(path, child), widen);
}

test("private creation under either extreme umask and feeder repair", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "modes-"));
  const initial = process.umask();
  t.after(() => {
    process.umask(initial);
    rmSync(root, { recursive: true });
  });
  const outside = join(root, "outside");
  writeFileSync(outside, "");
  chmodSync(outside, 0o644);
  for (const mask of [0, 0o777]) {
    const record = join(root, "record" + mask),
      usage = join(root, "usage" + mask),
      index = join(root, "index" + mask);
    const env = {
      GROVEMEMORY_DIR: record,
      GROVEMEMORY_USAGE_DIR: usage,
      GROVEMEMORY_INDEX_DIR: index,
    };
    process.umask(mask);
    const lock = onlyFeeder(record);
    assert.ok(lock);
    lock.release();
    process.umask(mask);
    const files = new LocalFolder(record);
    const stop = files.watch(() => {}, assert.fail);
    stop();
    const memory = openRecord(env, testRedactor());
    await memory.add({
      kind: "addition",
      id: "paint",
      text: "Use green",
      applies: "everywhere",
      saidAt: "2031-02-01T00:00:00.000Z",
    });
    await memory.finishChanges();
    await files.replace("example", "new");
    await new Ready(record).make(memory);
    process.umask(mask);
    await openUsage("feeder", env)?.add({
      kind: "health",
      strays: 1,
      at: "2031-02-01T00:00:00.000Z",
    });
    assert.ok(lstatSync(join(usage, "events/2031-02-01/feeder.ndjson")).isFile());
    process.umask(mask);
    const search = await openSearch(env, {
      embedder: new ScriptedEmbedder(64, { inputs: ["text"] }),
    });
    try {
      await search.search(said("green", 1), "green");
      inspect(index);
    } finally {
      await search.close();
    }
    symlinkSync(outside, join(record, "link"));
    for (const dir of [record, usage, index]) inspect(dir, true);
    chmodSync(join(record, "example"), 0o700);
    onlyFeeder(record, [usage, index])?.release();
    for (const dir of [record, usage, index]) inspect(dir);
    assert.equal(lstatSync(outside).mode & 0o777, 0o644);
  }
});

test("feeder repairs linked roots but skips links inside them", (t) => {
  const root = mkdtempSync(join(tmpdir(), "linked-"));
  const mask = process.umask();
  t.after(() => {
    process.umask(mask);
    rmSync(root, { recursive: true });
  });
  const outside = join(root, "outside");
  writeFileSync(outside, "");
  chmodSync(outside, 0o644);
  const targets = ["record", "events", "index"].map((name) => mkdtempSync(join(root, name)));
  const links = targets.map((target) => {
    writeFileSync(join(target, "item"), "");
    chmodSync(join(target, "item"), 0o644);
    chmodSync(target, 0o755);
    symlinkSync(outside, join(target, "nested"));
    symlinkSync(target, target + "-link", "dir");
    return target + "-link";
  });
  onlyFeeder(links[0]!, links.slice(1))?.release();
  for (const target of targets) inspect(target);
  assert.equal(lstatSync(outside).mode & 0o777, 0o644);
});

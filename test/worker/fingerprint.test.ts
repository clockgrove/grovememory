import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("a packed usage event fingerprints the shipped JavaScript", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fingerprint-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = execFileSync("npm", ["pack", "--silent", "--pack-destination", root], {
    encoding: "utf8",
  }).trim();
  execFileSync("tar", ["-xzf", join(root, archive), "-C", root]);
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
  const src = join(root, "package/dist/src");
  const { openUsage }: typeof import("../../src/open-usage.ts") = await import(
    pathToFileURL(join(src, "open-usage.js")).href
  );
  const usage = openUsage("hook", { GROVEMEMORY_USAGE_DIR: join(root, "events") });
  assert.ok(usage);
  await usage.add({
    kind: "told",
    session: "b",
    on: "SessionStart",
    messages: ["m1"],
    characters: 1,
    left: 0,
  });
  const { events } = await usage.events();
  const hash = createHash("sha256");
  for (const file of (await readdir(src, { recursive: true })).sort()) {
    if (file.endsWith(".js"))
      hash
        .update(file + "\0")
        .update(await readFile(join(src, file)))
        .update("\0");
  }
  assert.partialDeepStrictEqual(events[0], { kind: "told", program: hash.digest("hex") });
});

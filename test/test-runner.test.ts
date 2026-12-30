import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { loadOf, testArgs } from "../scripts/test.ts";

test("large hosts bound unit workers without overriding explicit concurrency", () => {
  assert.deepEqual(testArgs([], 24), ["--test-concurrency=8", "test/*.test.ts"]);
  assert.deepEqual(testArgs([], 4), ["test/*.test.ts"]);
  for (const args of [["--test-concurrency", "2"], ["--test-concurrency=2"]])
    assert.deepEqual(testArgs([...args, "test/live-feed.test.ts"], 24), [
      ...args,
      "test/live-feed.test.ts",
    ]);
});

test("separate option values keep discovery inside the unit suite", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "unit-runner-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "test/integration"), { recursive: true });
  await writeFile(join(cwd, "test/unit.test.ts"), 'console.log("unit loaded");');
  await writeFile(
    join(cwd, "test/integration/other.test.ts"),
    'throw Error("integration loaded");',
  );

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const args of [
    ["--test-concurrency", "2"],
    ["--test-name-pattern", "redact"],
  ]) {
    const output = execFileSync(process.execPath, [resolve("scripts/test.ts"), ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
    assert.match(output, /unit loaded/);
  }
});

test("a busy host leaves capacity for feeder checkpoints and detached redaction", () => {
  assert.deepEqual(testArgs([], 24, 42), ["--test-concurrency=1", "test/*.test.ts"]);
  assert.deepEqual(testArgs([], 8, 3.5), ["--test-concurrency=3", "test/*.test.ts"]);
  assert.deepEqual(testArgs(["--test-concurrency=4"], 8, 12), [
    "--test-concurrency=4",
    "test/*.test.ts",
  ]);
  assert.equal(loadOf({}, 2.5), 2.5);
});

test("a CI runner uses its processors whatever the last step left", () => {
  assert.deepEqual(testArgs([], 4, loadOf({ CI: "true" }, 2.5)), ["test/*.test.ts"]);
});

test("unit workers and hook subprocesses share a compile cache for just one run", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "unit-runner-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(
    join(cwd, "cache.test.ts"),
    `import { getCompileCacheDir } from "node:module";
     import { execFileSync } from "node:child_process";
     import { writeFileSync } from "node:fs";
     const child = execFileSync(process.execPath, ["-p", "require('node:module').getCompileCacheDir()"]);
     writeFileSync("paths", JSON.stringify([getCompileCacheDir(), child.toString().trim()]));`,
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_COMPILE_CACHE;
  env.NODE_DISABLE_COMPILE_CACHE = "1";
  execFileSync(process.execPath, [resolve("scripts/test.ts"), "cache.test.ts"], { cwd, env });
  const [worker, child] = JSON.parse(await readFile(join(cwd, "paths"), "utf8"));
  assert.ok(worker);
  assert.equal(child, worker);
  await assert.rejects(stat(worker), { code: "ENOENT" });
});

test("a test whose cleanup never ends fails and ends the run", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "unit-runner-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "test"));
  await writeFile(
    join(cwd, "test/stuck.test.ts"),
    `import test from "node:test";
    test("stuck", (t) => {
      setInterval(() => {}, 1000);
      t.after(() => new Promise(() => {}));
      throw new Error("The reason.");
    });`,
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = () =>
    execFileSync(process.execPath, [resolve("scripts/test.ts"), "--test-timeout=500"], {
      ...{ cwd, env, encoding: "utf8", stdio: "pipe", timeout: 30_000 },
    });
  assert.throws(run, (error: { status: number; stdout: string }) => {
    assert.equal(error.status, 1);
    assert.match(error.stdout, /The reason/);
    return true;
  });
});

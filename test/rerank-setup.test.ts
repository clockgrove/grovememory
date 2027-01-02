import { fork, execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { VERSION } from "../src/version.ts";
import { home } from "./helpers/setup.ts";
import { fakeCard } from "./helpers/rerank.ts";

test("search-only setup defaults to local ordering, keeps the files and lists their size", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS = fakeCard("coreml");
  assert.doesNotMatch(h.cli(["setup", "--search-only", "--no-rerank"]), /ordering|install model/);
  assert.match(h.setup("search\nn\n", 0, false, true), /600 MB.*Enable better ordering/s);
  assert.match(h.cli(["status"]), /off/);
  const out = h.cli(["setup", "--search-only"]);
  assert.match(out, /600 MB.*install model.*on \(coreml/s);
  assert.ok(!existsSync(h.env.GROVEMEMORY_INDEX_DIR));
  const folder = join(h.dir, "rerank");
  const asset = join(folder, "unchanged");
  await writeFile(asset, "clay");
  h.cli(["setup", "--search-only"]);
  assert.equal(await readFile(asset, "utf8"), "clay");
  await writeFile(join(folder, "last-ms"), "421");
  assert.match(h.cli(["status"]), /on \(coreml.*421 ms/);
  assert.ok(h.cli(["setup", "--check"]).includes("Better ordering (7 bytes): " + folder));
  assert.ok(h.cli(["uninstall"]).includes("Better ordering (7 bytes)"));
  h.cli(["rerank", "off"]);
  assert.ok(existsSync(asset));
  assert.match(h.cli(["status"]), /off/);
  h.cli(["rerank", "off", "--remove"]);
  assert.ok(!existsSync(folder));
});

test("search-only setup replaces the previous release even at the same CLI path", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS = fakeCard("coreml");
  h.cli(["setup", "--search-only"]);
  const current = await readFile(h.unit, "utf8");
  const marker = current.indexOf("GROVEMEMORY_FEEDER_VERSION");
  assert.ok(marker >= 0);
  const old = current.slice(0, marker) + current.slice(marker).replace(VERSION, "0.0.0");
  assert.notEqual(old, current);
  await writeFile(h.unit, old);
  h.cli(["setup", "--search-only"]);
  assert.equal(await readFile(h.unit, "utf8"), current);
  assert.match(h.cli(["status"]), /on \(coreml/);
});

test("decisions setup asks once and a failed optional download leaves setup ready", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS += " " + fakeCard("cuda", true);
  const out = h.setup("made-up\neverything\n2\n\n\n");
  assert.equal(out.match(/Enable better ordering/g)?.length, 1);
  assert.match(out, /Ready\./);
  assert.match(out, /download failed/);
  assert.match(h.cli(["status"]), /off/);
});

test("closing the ordering prompt skips the download but pressing Enter accepts", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS = fakeCard("coreml");
  const closed = h.setup("search\n", 0, false, true);
  assert.match(closed, /Enable better ordering/);
  assert.doesNotMatch(closed, /install model/);
  assert.match(h.setup("search\n\n", 0, false, true), /install model/);
});

test("setup renews consent when installed model files disappear", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS = fakeCard("coreml");
  h.cli(["setup", "--search-only"]);
  assert.doesNotMatch(h.setup("search\n", 0, false, true), /Enable better ordering/);
  await rm(join(h.dir, "rerank", "weights"));
  const out = h.setup("search\nn\n", 0, false, true);
  assert.match(out, /600 MB.*Enable better ordering/s);
  assert.doesNotMatch(out, /install model/);
  assert.match(h.cli(["status"]), /Better ordering: off/);
  assert.doesNotMatch(h.cli(["setup", "--search-only"]), /Enable better ordering|install model/);
});

test("macOS restarts gracefully only when the scoring socket is unavailable", async (t) => {
  const h = await home(t);
  const agents = join(h.root, "Library/LaunchAgents");
  await mkdir(agents, { recursive: true });
  await writeFile(join(agents, "com.clockgrove.grovememory.plist"), "installed");
  await writeFile(join(h.root, "running"), "");
  const log = join(h.root, "actions");
  await writeFile(
    join(h.root, "launchctl"),
    `#!/bin/sh
cd "$HOME"
case "$1" in
  print)
    if test -f stopping; then
      rm stopping running
      exit 1
    fi
    if test -f draining; then
      mv draining stopping
      if test -n "$INTERRUPT"; then kill -s "$INTERRUPT" "$PPID"; fi
    fi
    test -f running && echo 'state = running' ;;
  print-disabled) exit 0 ;;
  bootout) echo bootout >> actions; touch draining; exit "$BOOTOUT_STATUS" ;;
  bootstrap) echo bootstrap >> actions; touch running ;;
  *) echo "$*" >> actions ;;
esac
`,
  );
  // The old job is still running at the first print after either bootout result.
  for (const status of ["0", "36"]) {
    await writeFile(log, "");
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import {syncBuiltinESMExports} from "node:module";
    import net from "node:net";
    Object.defineProperty(process,"platform",{value:"darwin"});
    const { restartRunningFeeder } = await import("./src/service.ts");
    await restartRunningFeeder();
    net.createConnection = () => {
      const socket = new net.Socket();
      process.nextTick(() => socket.emit("connect"));
      return socket;
    };
    syncBuiltinESMExports();
    await restartRunningFeeder();
  `,
      ],
      { env: { ...h.env, BOOTOUT_STATUS: status } },
    );
    assert.equal(await readFile(log, "utf8"), "bootout\nbootstrap\n");
    assert.ok(existsSync(join(h.root, "running")));
  }
  for (const signal of ["INT", "HUP"]) {
    await writeFile(log, "");
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        Object.defineProperty(process, "platform", {value: "darwin"});
        const { restartRunningFeeder } = await import("./src/service.ts");
        await restartRunningFeeder();
      `,
      ],
      { env: { ...h.env, BOOTOUT_STATUS: "0", INTERRUPT: signal }, encoding: "utf8" },
    );
    assert.equal(result.signal, "SIG" + signal);
    assert.equal(await readFile(log, "utf8"), "bootout\nbootstrap\n");
    assert.match(result.stderr, /Waiting for the feeder to finish its current batch/);
    assert.ok(existsSync(join(h.root, "running")));
  }
});

test("both ways of enabling ordering restart an existing search-only feeder", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS = fakeCard("coreml");
  h.cli(["setup", "--search-only", "--no-rerank"]);
  const restarted = join(h.root, "restarted");
  assert.ok(!existsSync(restarted));
  h.cli(["setup", "--search-only"]);
  assert.ok(existsSync(restarted));
  await rm(restarted);
  h.cli(["rerank", "on", "--yes"]);
  assert.ok(existsSync(restarted));
});

test("a socket startup failure is reported once and history still scans", async (t) => {
  const h = await home(t);
  h.env.NODE_OPTIONS = fakeCard("coreml");
  h.cli(["rerank", "on", "--yes"]);
  await writeFile(join(h.dir, "run"), "blocked");
  const child = fork("src/history-worker.ts", [], { env: h.env, execArgv: [] });
  t.after(() => {
    child.kill();
  });
  const reports: unknown[] = [];
  const closed = once(child, "exit");
  child.on("message", (status) => {
    reports.push(status);
    if (status === "done" || status === "failed") child.disconnect();
  });
  child.send({
    record: h.env.GROVEMEMORY_DIR,
    settings: h.settings,
    roots: [h.logs],
    decisionsSince: false,
  });
  assert.deepEqual(await closed, [0, null]);
  assert.deepEqual(reports, ["scoring-failed", "done"]);
});

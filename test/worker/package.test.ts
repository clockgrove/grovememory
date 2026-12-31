import assert from "node:assert/strict";
import { execFileSync, spawn, type SpawnSyncReturns, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { Usage } from "../../src/usage.ts";
import { said } from "../helpers/items.ts";
import { testRedactor } from "../helpers/redactor.ts";

test("install the packed command and run the memory without a checkout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pack-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync("npm", ["pack", "--pack-destination", root, "--silent"], { stdio: "inherit" });
  const [tar] = await readdir(root);
  assert.ok(tar && tar.endsWith(".tgz"));
  const cwd = join(root, "empty");
  for (let attempt = 0; ; attempt++) {
    await mkdir(cwd);
    const install: SpawnSyncReturns<string> = spawnSync(
      "npm",
      ["install", "--omit=dev", "--no-fund", "--no-audit", join(root, tar)],
      {
        env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: "skip" },
        cwd,
        encoding: "utf8",
        stdio: ["inherit", "inherit", "pipe"],
      },
    );
    if (install.error) throw install.error;
    process.stderr.write(install.stderr);
    if (install.status === 0) break;
    // npm can advertise a new version before its tarball has reached the registry.
    if (
      attempt ||
      !/404 Not Found - GET https:\/\/registry\.npmjs\.org\/\S+\.tgz\b/.test(install.stderr)
    )
      assert.fail(`npm install failed: ${install.signal ?? install.status}`);
    await rm(cwd, { recursive: true });
    await setTimeout(30000);
  }
  const installed = join(cwd, "node_modules/@clockgrove/grovememory");
  for (const file of await readdir(installed, { recursive: true })) {
    assert.match(file, /^(?:README.md|LICENSE|package.json|dist(?:\/.*)?)$/);
    assert.doesNotMatch(file, /\.ts$|page-made-up|page-local|\b(?:test|fixtures|evals|docs)\b/);
  }
  const bin = join(cwd, "node_modules/.bin/grovememory");
  const path = join(root, "bin");
  await mkdir(path);
  await symlink(process.execPath, join(path, "node"));
  const env = { HOME: root, PATH: path, TMPDIR: root, CLAUDE_CODE_SESSION_ID: "gate" };
  const options = { cwd, env, encoding: "utf8" } as const;
  const run = (...args: string[]) => execFileSync(bin, args, options);
  const emptyHome = await mkdtemp(join(root, "home-"));
  const check = spawnSync(bin, ["setup", "--check"], {
    ...options,
    env: { ...env, HOME: emptyHome },
  });
  assert.equal(check.status, 1, check.stderr);
  assert.match(check.stdout, /^Node 26\+ OK$/m);
  assert.match(check.stdout, /^Feeder service is missing or invalid\.$/m);
  assert.match(check.stdout, /^Run grovememory setup to finish or repair the installation\.$/m);
  const help = run();
  assert.equal(help, run("--help"));
  const commands = help
    .trimEnd()
    .split("\n")
    .slice(2)
    .map((line) => line.trim().split(" ")[0]);
  assert.deepEqual(commands, [
    "before",
    "connect",
    "daily",
    "deploy",
    "dream",
    "erase",
    "export",
    "feed",
    "holding",
    "hook",
    "index-log",
    "past-page",
    "redact-again",
    "reread",
    "service",
    "session",
    "setup",
    "stdio",
    "take-down",
    "uninstall",
    "words",
  ]);
  for (const name of commands) {
    const directory = ["deploy", "index-log", "take-down"].includes(name!) ? "scripts" : "src";
    assert.ok((await readFile(join(installed, "dist", directory, name + ".js"), "utf8")).length);
    assert.ok(run(name!, "--help").startsWith("Usage: grovememory " + name + " "));
  }
  const home = join(root, ".grovememory");
  const settings = join(home, "settings");
  const logs = join(root, ".claude", "projects", "gate");
  await mkdir(logs, { recursive: true });
  const timestamp = "2031-01-02T03:04:05.000Z";
  const message = {
    type: "user",
    uuid: "egg",
    sessionId: "gate",
    isSidechain: false,
    timestamp,
    origin: { kind: "human" },
    message: { role: "user", content: "Check the nest at noon." },
  };
  await writeFile(join(logs, "gate.jsonl"), JSON.stringify(message) + "\n");
  const connected = run("connect", "on");
  assert.match(connected, /^Connected:\ngate\n/);
  assert.ok(!connected.includes(root));
  assert.equal(await readFile(join(settings, "sessions/gate"), "utf8"), "on");
  const record = new MemoryRecord(new LocalFolder(join(home, "record")), testRedactor());
  for (const { receivedAt: _, ...item } of said("hens", 1, {
    text: "Feed the hens at dawn",
    applies: "everywhere",
  }))
    await record.add(item);
  const hook = execFileSync(bin, ["hook"], {
    ...options,
    input: JSON.stringify({
      session_id: "gate",
      hook_event_name: "SessionStart",
      source: "startup",
      cwd,
    }),
  });
  const context = JSON.parse(hook).hookSpecificOutput.additionalContext;
  for (const message of [connected, context])
    assert.match(message, /^grovememory session what_holds$/m);
  assert.match(context, /\[hens\]/);
  const client = new Client({ name: "gate", version: "1" });
  try {
    await client.connect(new StdioClientTransport({ command: bin, args: ["stdio"], env, cwd }));
    const held = await client.callTool({ name: "what_holds", arguments: {} });
    assert.ok(!held.isError);
    assert.match(JSON.stringify(held.content), /Feed the hens at dawn/);
  } finally {
    await client.close();
  }
  assert.match(run("session", "what_holds"), /\[hens\]/);
  // An explicit record takes precedence even when the saved setting cannot be read.
  await mkdir(join(settings, "record-dir"));
  assert.match(
    execFileSync(bin, ["session", "what_holds"], {
      ...options,
      env: { ...env, GROVEMEMORY_DIR: join(home, "record") },
    }),
    /\[hens\]/,
  );
  assert.match(run("erase", "m-hens"), /Erased here for good: 2 items/);
  assert.deepEqual(await record.items(), []);
  assert.equal(
    run("deploy", "--check").trim(),
    "Local deployment check passed. The Worker builds.",
  );
  const deployment = spawnSync(
    bin,
    ["deploy", "--dry-run", "--owner", "gate@example.com"],
    options,
  );
  assert.equal(deployment.status, 1);
  assert.match(deployment.stderr, /^Set CLOUDFLARE_API_TOKEN/);
  // Exercise the installed Wrangler and the real bundle without contacting Cloudflare.
  const out = join(root, "bundle");
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {runWrangler} from "./node_modules/@clockgrove/grovememory/dist/scripts/cloudflare.js";
 const run=runWrangler({...process.env,CLOUDFLARE_CF_FETCH_ENABLED:"false"},{in:{account_id:"example"}});
 await run(["deploy","--dry-run","--containers-rollout","none","--outdir",process.argv[1]]);
 `,
      out,
    ],
    options,
  );
  assert.match(await readFile(join(out, "worker.js"), "utf8"), /GroveIndexServer/);
  assert.ok((await readdir(out)).some((file) => file.endsWith("marked.js")));
  assert.ok(!(await readdir(join(installed, "dist"))).includes(".wrangler"));
  // The readers of past sessions are threads that start from a file of the package.
  const history = { ...env, GROVEMEMORY_DIR: join(root, "history") };
  const service = spawn(bin, ["feed", "--search-only", logs], {
    cwd,
    env: history,
    stdio: "inherit",
  });
  const stopped = once(service, "exit");
  try {
    const typed = () =>
      spawnSync(bin, ["session", "past_typed"], { ...options, env: history }).stdout;
    await t.waitFor(() => assert.match(typed(), /Check the nest at noon\./), {
      timeout: 30000,
      interval: 200,
    });
  } finally {
    service.kill("SIGTERM");
    await stopped;
  }
  // Keep reading paused and the hosted redactor offline. The new message must wait for it.
  await writeFile(join(settings, "off"), "");
  const usage = join(root, "moved");
  await mkdir(usage);
  const events = new Usage(new LocalFolder(usage), "feeder");
  const feeder = spawn(bin, ["feed", "--all"], {
    cwd,
    env: {
      ...env,
      GROVEMEMORY_USAGE_DIR: usage,
      GROVEMEMORY_DIR: join(root, "fresh"),
      AI_GATEWAY_API_KEY: "unused",
      NODE_OPTIONS:
        "--permission --allow-fs-read=* --allow-fs-write=* --allow-child-process --allow-addons --allow-worker",
    },
    stdio: "inherit",
  });
  const ended = once(feeder, "exit");
  try {
    const changed = t.waitFor(
      async () => {
        const { events: saved } = await events.events();
        assert.ok(
          saved.some(
            (event) =>
              event.kind === "health" &&
              event.behind?.some(
                (step) =>
                  step.step === "messages" && step.waiting === 1 && step.oldest === timestamp,
              ),
          ),
          JSON.stringify(saved),
        );
      },
      { timeout: 30000, interval: 100 },
    );
    await Promise.race([
      changed,
      ended.then(() => assert.fail("feeder stopped before writing usage")),
    ]);
    feeder.kill("SIGTERM");
    assert.deepEqual(await ended, [0, null]);
  } finally {
    feeder.kill("SIGKILL");
  }
});

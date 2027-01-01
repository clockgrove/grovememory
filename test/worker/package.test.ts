import { fakeCard } from "../helpers/rerank.ts";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { home as setupHome } from "../helpers/setup.ts";
import { VERSION } from "../../src/version.ts";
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
  const registry = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(https?_proxy|no_proxy|npm_config_.*proxy)$/i.test(key),
    ),
  );
  const gpuHome = await mkdtemp(join(root, "gpu-"));
  const gpu = {
    ...registry,
    HOME: gpuHome,
    PATH: process.env.PATH,
    NODE_OPTIONS: fakeCard("cuda"),
    npm_config_cache: process.env.npm_config_cache ?? join(root, "cache"),
  };
  const enable = execFileSync(bin, ["rerank", "on", "--yes"], { cwd, env: gpu, encoding: "utf8" });
  assert.match(
    enable,
    /300 MB.*717 MB.*GroveIndex.*350 MB.*install CUDA.*install model.*on \(cuda/s,
  );
  assert.match(execFileSync(bin, ["status"], { cwd, env: gpu, encoding: "utf8" }), /on \(cuda/);
  assert.ok(!(await readdir(join(gpuHome, ".grovememory"))).includes("index"));
  execFileSync(bin, ["rerank", "off", "--remove"], { cwd, env: gpu });
  assert.deepEqual(await readdir(join(gpuHome, ".grovememory/parts/decisions")), []);
  await rm(gpuHome, { recursive: true });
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
    "rerank",
    "service",
    "session",
    "setup",
    "status",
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
  const files = await readdir(join(cwd, "node_modules"), { recursive: true });
  for (const name of ["@clockgrove/groveindex", "wrangler", "cloudflare", "onnxruntime-node"])
    assert.ok(!files.some((file) => file === name || file.endsWith("/node_modules/" + name)), name);

  const h = await setupHome(t);
  const project = join(h.logs, "gate");
  await mkdir(project);
  await writeFile(join(project, "gate.jsonl"), JSON.stringify(message) + "\n");
  const offline = {
    ...h.env,
    PATH: path + ":" + h.env.PATH,
    CLAUDE_CODE_SESSION_ID: "gate",
    NODE_OPTIONS:
      fakeCard() +
      " --import=data:text/javascript," +
      encodeURIComponent(`
    import {Socket} from "node:net";
    globalThis.fetch = Socket.prototype.connect = () => {throw new Error("offline")};
  `),
  };
  const local = (...args: string[]) =>
    execFileSync(bin, args, { cwd, env: offline, encoding: "utf8" });
  local("setup", "--search-only");
  assert.match(local("setup", "--check"), /Feeder service OK/);
  const cli = join(installed, "dist/src/grovememory.js");
  assert.ok((await readFile(h.unit, "utf8")).includes(cli));
  const scan = spawn(process.execPath, [cli, "feed", "--search-only", join(h.logs, "*")], {
    env: offline,
    cwd,
    timeout: 20000,
  });
  const scanStopped = once(scan, "exit");
  try {
    const [line] = await Promise.race([
      once(createInterface({ input: scan.stderr }), "line"),
      scanStopped,
    ]);
    assert.equal(line, "First session history scan complete.");
    local("connect", "on");
    const tools = new Client({ name: "history", version: "1" });
    try {
      await tools.connect(
        new StdioClientTransport({ command: bin, args: ["stdio"], env: offline, cwd }),
      );
      for (const [name, args] of Object.entries({
        past_find: { query: "nest" },
        past_grep: { pattern: "nest" },
        past_typed: {},
        past_read: { entry: 1 },
      })) {
        const result = await tools.callTool({ name, arguments: args });
        assert.match(
          JSON.stringify(result.content),
          /Check the nest at noon/,
          name + JSON.stringify(result.content),
        );
      }
    } finally {
      await tools.close();
    }
  } finally {
    scan.kill();
    await scanStopped;
  }
  const page = spawn(bin, ["past-page"], { env: offline, cwd, timeout: 20000 });
  const closed = once(page, "exit");
  try {
    const [url] = await Promise.race([
      once(createInterface({ input: page.stdout }), "line"),
      closed,
    ]);
    assert.match(await (await fetch(url)).text(), /Search past sessions/);
  } finally {
    page.kill();
    await closed;
  }
  assert.ok(!(await readdir(h.dir)).includes("parts"));

  // Use the real installer, with the same provider and model substitutes as the setup tests.
  const online = {
    ...registry,
    ...h.env,
    PATH: h.root + ":" + process.env.PATH,
    npm_config_cache: process.env.npm_config_cache ?? join(root, "cache"),
  };
  const setup = (env: NodeJS.ProcessEnv) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import {setup} from "./node_modules/@clockgrove/grovememory/dist/src/setup.js";
    process.stdin.isTTY=true;
    if(!await setup(false,async ()=>"models"))process.exitCode=1;
  `,
      ],
      { env, cwd, input: "decisions\nmade-up\neverything\n2\n", encoding: "utf8" },
    );
  const first = setup(online);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.match(first.stderr, /Fetching GroveIndex.*GB/);
  const decision = join(h.dir, "parts/decisions", VERSION);
  const pinned = join(decision, "dist/src/grovememory.js");
  const original = await readFile(h.unit, "utf8");
  const servicePath = (path: string) =>
    process.platform === "darwin" ? path : path.replaceAll("%", "%%");
  assert.ok(original.includes(servicePath(pinned)), original);
  const modules = join(decision, "node_modules");
  assert.ok(!(await readdir(modules)).includes("wrangler"));
  assert.ok(
    !(await readdir(join(modules, "onnxruntime-node"), { recursive: true })).some((file) =>
      file.includes("providers_cuda"),
    ),
  );
  const globalSearch = pathToFileURL(join(installed, "dist/src/search.js")).href;
  const openInstalledIndex = () =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { ScriptedEmbedder } from "@clockgrove/groveindex";
    import { openSearch } from ${JSON.stringify(globalSearch)};
    const search = await openSearch(process.env,{embedder:new ScriptedEmbedder(64,{inputs:["text"]})});
    await search.close();
  `,
      ],
      { cwd: decision, env: online },
    );
  openInstalledIndex();
  const versionFile = join(installed, "dist/src/version.js");
  const saved = await readFile(versionFile, "utf8");
  await writeFile(versionFile, 'export const VERSION="next";');
  openInstalledIndex();
  const failure = setup({
    ...online,
    npm_config_offline: "true",
    npm_config_cache: join(root, "empty-cache"),
  });
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Could not install decisions:.*Run grovememory setup again/);
  assert.doesNotMatch(failure.stdout, /Models key/);
  assert.equal(await readFile(h.unit, "utf8"), original);
  assert.equal(
    execFileSync(process.execPath, [pinned, "--version"], { encoding: "utf8" }).trim(),
    VERSION,
  );
  openInstalledIndex();
  const update = setup({ ...online, npm_config_offline: "true" });
  assert.equal(update.status, 0, update.stderr + update.stdout);
  assert.equal(await readFile(join(h.dir, "parts/decisions/.service-version"), "utf8"), "next");
  assert.ok(
    (await readFile(h.unit, "utf8")).includes(
      servicePath(join(h.dir, "parts/decisions/next/dist/src/grovememory.js")),
    ),
  );
  await writeFile(
    join(h.dir, "parts/decisions/next/node_modules/@clockgrove/groveindex/package.json"),
    '{"version":"0"}',
  );
  const broken = spawnSync(bin, ["setup", "--check"], { env: online, cwd, encoding: "utf8" });
  assert.equal(broken.status, 1);
  assert.ok(broken.stdout.includes("Other decisions release: " + decision), broken.stdout);
  assert.match(broken.stdout, /groveindex.*wrong version/);
  assert.match(
    execFileSync(bin, ["uninstall"], { env: online, cwd, encoding: "utf8" }),
    /Optional packages/,
  );
  await writeFile(versionFile, saved);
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
  // The same search can succeed serially if the packaged worker fails to load.
  // The database identifies its producer by a digest of the installed code.
  const { Ready } = await import(pathToFileURL(join(installed, "dist/src/ready.js")).href);
  await new Ready(join(home, "record")).make(record);
  const observe = join(root, "observe.mjs");
  await writeFile(
    observe,
    `process.on("worker", worker => worker.once("message", result => {
      if (result?.stamps) console.error("Received record stamps");
    }));`,
  );
  const search = spawnSync(bin, ["session", "past_typed"], {
    ...options,
    env: { ...env, NODE_OPTIONS: `--import=${pathToFileURL(observe)}` },
  });
  assert.equal(search.status, 0, search.stderr);
  assert.match(search.stderr, /^Received record stamps$/m);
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
    execFileSync(bin, ["deploy", "--check"], {
      ...options,
      env: {
        ...env,
        ...registry,
        PATH: process.env.PATH,
        npm_config_cache: online.npm_config_cache,
      },
    }).trim(),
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
 import {runWrangler} from "./dist/scripts/cloudflare.js";
 const run=runWrangler({...process.env,CLOUDFLARE_CF_FETCH_ENABLED:"false"},{in:{account_id:"example"}});
 await run(["deploy","--dry-run","--containers-rollout","none","--outdir",process.argv[1]]);
 `,
      out,
    ],
    { ...options, cwd: join(home, "parts/deploy", VERSION) },
  );
  assert.match(await readFile(join(out, "worker.js"), "utf8"), /GroveIndexServer/);
  assert.ok((await readdir(out)).some((file) => file.endsWith("marked.js")));
  assert.ok(!(await readdir(join(installed, "dist"))).includes(".wrangler"));
  const deploy = join(home, "parts/deploy", VERSION);
  assert.ok(!(await readdir(join(deploy, "dist"))).includes(".wrangler"));
  await rm(join(deploy, "node_modules/wrangler/package.json"));
  const previousDeploy = join(home, "parts/deploy/previous");
  await mkdir(previousDeploy);
  const damaged = spawnSync(bin, ["setup", "--check"], options);
  assert.equal(damaged.status, 1);
  assert.ok(damaged.stdout.includes("Other deploy release: " + previousDeploy), damaged.stdout);
  assert.match(damaged.stdout, /Deployment packages .*wrangler.*deploy --check/);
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

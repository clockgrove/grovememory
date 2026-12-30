import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openIndex, ScriptedEmbedder } from "@clockgrove/groveindex";
import { openAccount } from "../scripts/cloudflare.ts";
import { takeDown } from "../scripts/take-down.ts";
import { fakeCloudflare } from "./helpers/cloudflare.ts";
import { FIELDS } from "../src/hits.ts";
import { openSearch } from "../src/search.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { watchLogs } from "../src/watch.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

const mac = process.platform === "darwin";
const text = (path: string) => readFile(path, "utf8");

// Only external programs and the large model download stand in for the owner's system.
async function home(t: TestContext, withLogs = true) {
  const root = await mkdtemp(join(tmpdir(), "nest ' % -"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, ".grovememory");
  const settings = join(dir, "settings");
  const config = join(settings, "feeder.json");
  const hooks = join(root, ".claude/settings.json");
  const logs = join(root, ".claude/projects");
  if (withLogs) await mkdir(logs, { recursive: true });
  const unit = join(
    root,
    mac
      ? "Library/LaunchAgents/com.clockgrove.grovememory.plist"
      : ".config/systemd/user/grovememory.service",
  );
  // Simulate only the provider responses. Both SDK and HTTP requests stay in process.
  const providers = `
    globalThis.fetch = async (url, init) => {
      const auth = new Headers(init.headers).get("authorization");
      if (!auth?.startsWith("Bearer ")) throw new Error("missing authorization");
      if (auth.endsWith("offline")) throw new Error("network down");
      if (auth.endsWith("refused")) return Response.json({error:{message:"invalid"}},{status:401});
      if (new URL(url).pathname === "/v1/credits") return Response.json({balance:"1",total_used:"0"});
      if (String(url) === "https://openrouter.ai/api/v1/key") return Response.json({data:{label:"test"}});
      throw new Error("unexpected request");
    };
  `;
  const env = {
    NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(providers),
    HOME: root,
    PATH: root + ":/usr/bin:/bin",
    TZ: "UTC",
    GROVEMEMORY_DIR: join(dir, "record"),
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_USAGE_DIR: join(dir, "usage"),
    GROVEMEMORY_INDEX_DIR: join(dir, "index"),
    GROVEMEMORY_CACHE_DIR: join(dir, "cache"),
    GROVEMEMORY_BRIEF_DIR: join(dir, "briefs"),
    GROVEINDEX_STATE: dir,
  };
  const script = `#!/bin/sh
cd "$HOME"
case "$*" in
  "--user is-enabled"*) test -f enabled && echo enabled ;;
  "--user is-active"*) test -f running ;;
  "--user enable"*) touch enabled ;;
  "--user start"*|bootstrap*|kickstart*) touch running ;;
  "--user stop"*|bootout*) rm -f running ;;
  "--user disable"*) rm -f running enabled ;;
  "show-user"*) test -f linger && echo yes ;;
  enable-linger) touch linger ;;
  print-disabled*) exit 0 ;;
  print*) test -f running && echo 'state = running' ;;
  *) exit 0 ;;
esac
`;
  for (const name of ["gh", "git", "systemctl", "loginctl", "launchctl"])
    await writeFile(join(root, name), script, { mode: 0o700 });
  function run(args: string[], input = "", expected = 0) {
    const result = spawnSync(process.execPath, args, {
      env,
      input,
      encoding: "utf8",
      timeout: 20000,
    });
    const out = result.stdout + result.stderr;
    assert.equal(result.status, expected, out);
    return out;
  }
  const cli = (args: string[], expected = 0) => run(["src/grovememory.ts", ...args], "", expected);
  const setup = (input = "", expected = 0, check = false) =>
    run(
      [
        "--input-type=module",
        "-e",
        `
    import {setup} from "./src/setup.ts";
    process.stdin.isTTY = true;
    let ready=${!input};
    if(!await setup(${check},async install=>{
      if(install){
        if(process.env.FAIL_DOWNLOAD) throw new Error("fetch failed");
        console.log("fetch models");
        ready=true;
      }
      return ready?"models":undefined;
    })) process.exitCode=1;
  `,
      ],
      input,
      expected,
    );
  return { root, dir, env, logs, hooks, settings, config, unit, cli, setup };
}
const answers = "made-up-value\nnow\n2.5\n";

test("setup blockers list only missing prerequisites and end with a retry", async (t) => {
  const h = await home(t);
  await writeFile(join(h.root, "gh"), '#!/bin/sh\ntest "$1" = "--version"\n');
  const retry = "Complete the steps above, then run grovememory setup again.";
  assert.deepEqual(h.setup("", 1).trim().split("\n"), [
    "gh sign-in is missing or invalid. Run gh auth login",
    retry,
  ]);
  h.env.PATH = h.root;
  for (const name of ["git", "gh"]) await rm(join(h.root, name));
  await writeFile(join(h.root, "apt"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  assert.deepEqual(h.setup("", 1).trim().split("\n"), [
    "git is missing or invalid. Run sudo apt install git",
    "gh is missing or invalid. Run sudo apt install gh",
    retry,
  ]);
  h.env.NODE_OPTIONS +=
    " --import=data:text/javascript," +
    encodeURIComponent('Object.defineProperty(process.versions, "node", {value: "25.0.0"})');
  assert.match(
    h.cli(["setup"], 1).trim(),
    /Node 26.*npm install --global node@26.*run grovememory setup again\.$/,
  );
  assert.ok(!existsSync(h.dir));
});

test("missing Claude logs explain how to create them before retrying", async (t) => {
  const h = await home(t, false);
  assert.deepEqual(h.setup("", 1).trim().split("\n"), [
    "Claude logs are missing. Run claude to start Claude Code once and create them.",
    "Complete the steps above, then run grovememory setup again.",
  ]);
  assert.ok(!existsSync(h.logs));
  assert.ok(!existsSync(h.dir));
});

test("setup requires a terminal before asking for a key", async (t) => {
  const h = await home(t);
  const out = h.cli(["setup"], 1);
  assert.match(out, /setup needs a terminal/);
  assert.doesNotMatch(out, /Models key|Cloudflare/);
  assert.ok(!existsSync(h.dir));
});

test("installation guidance covers disk, time, scripts and minimal Linux systems", async () => {
  for (const path of ["README.md", "skills/grovememory-setup/reference.md"]) {
    const guide = await text(path);
    const requirements =
      path === "README.md" ? guide.split("## Requirements")[1]!.split("## ")[0]! : guide;
    assert.match(requirements, /few minutes and about 1\.6 GB on disk/);
    assert.match(requirements, /ignore npm.*install scripts.*GroveMemory works without them/);
    assert.match(requirements, /minimal Debian or Ubuntu.*Node 26 needs .*libatomic1/);
  }
});

test("setup 1 checks prerequisites and saves a hidden owner-only key", async (t) => {
  const h = await home(t);
  const out = h.setup(answers);
  for (const part of ["Node 26+", "git", "gh", "gh sign-in", "Models key (0600)"])
    assert.ok(out.includes(part + " OK"));
  assert.ok(!out.includes("made-up-value"));
  const key = join(h.settings, "ai-gateway-key");
  assert.equal(await text(key), "made-up-value\n");
  assert.equal((await stat(key)).mode & 0o777, 0o600);
  for (const name of ["git", "gh"]) await writeFile(join(h.root, name), "#!/bin/sh\nexit 1\n");
  await writeFile(join(h.root, "brew"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const failed = h.cli(["setup", "--check"], 1);
  for (const name of ["git", "gh"]) assert.ok(failed.includes("install " + name));
});

test("setup 2 prices all cutoffs and refuses an unchosen first start", async (t) => {
  const h = await home(t);
  const project = join(h.logs, "orchard");
  await mkdir(project, { recursive: true });
  const rows = ["2020-01-01", "2021-02-03"].map((day, n) =>
    JSON.stringify({
      type: "user",
      uuid: "egg" + n,
      sessionId: "gate",
      isSidechain: false,
      timestamp: day + "T09:00:00.000Z",
      origin: { kind: "human" },
      message: { role: "user", content: "Check the nest." },
    }),
  );
  await writeFile(join(project, "gate.jsonl"), rows.join("\n") + "\n");
  assert.match(
    h.cli(["feed", project], 1),
    /The record is empty, so choose --since <time> or --all, or run grovememory setup\./,
  );
  const out = h.setup("made-up\n2021-01-01\nyes\n3\n");
  assert.match(out, /From now - 0 new messages, \$0.0000/);
  assert.match(out, /Everything - 2 new messages, unknown.*\$0.0085/);
  assert.match(out, /From 2021-01-01 - 1 new messages, unknown.*\$0.0043/);
  assert.equal(JSON.parse(await text(h.config)).since, "2021-01-01T00:00:00.000Z");
  assert.match(await text(h.unit), /--since/);
});

test("setup 3 carries a positive daily limit into the service", async (t) => {
  const h = await home(t);
  const setup = h.setup("made-up\neverything\n4.75\n");
  assert.match(setup, /per UTC day/);
  assert.match(setup, /Daily spending limit \$4\.75/);
  assert.match(setup, /Daily judging limit \$0\.50/);
  const judging = join(h.settings, "judging-limit");
  assert.equal(await text(judging), "0.50\n");
  await writeFile(judging, "0.20");
  assert.deepEqual(JSON.parse(await text(h.config)), { since: "all", limit: 4.75 });
  const unit = await text(h.unit);
  assert.match(unit, /--all/);
  assert.match(unit, /--max-usd-a-day.*4\.75/s);
  await writeFile(h.config, JSON.stringify({ since: "all", limit: -1 }));
  const repaired = h.setup("0\n5\n");
  await writeFile(judging, "oops");
  assert.match(h.setup(), /Daily judging limit \$0\.00 \(paused\).*judging-limit/);
  assert.equal(await text(judging), "oops");
  assert.match(repaired, /Daily judging limit \$0\.20/);
  assert.doesNotMatch(repaired, /Read from now/);
  assert.match(repaired, /positive dollar amount/);
  assert.deepEqual(JSON.parse(await text(h.config)), { since: "all", limit: 5 });
});

test("setup 4 leaves the feeder stopped after a successful exit", async (t) => {
  const h = await home(t);
  h.setup(answers);
  const unit = await text(h.unit);
  if (mac) {
    const plist = spawnSync("plutil", ["-convert", "json", "-o", "-", h.unit], {
      encoding: "utf8",
    });
    assert.equal(plist.status, 0, plist.stderr);
    assert.deepEqual(JSON.parse(plist.stdout).KeepAlive, { SuccessfulExit: false });
  } else {
    assert.deepEqual(unit.match(/^Restart=.*$/gm), ["Restart=on-failure"]);
    await writeFile(h.unit, unit.replace("Restart=on-failure", "Restart=always"));
    h.setup();
    assert.equal(await text(h.unit), unit);
  }
});

test("setup 4 installs a native service with PATH and controls its lifecycle", async (t) => {
  const h = await home(t);
  h.setup(answers);
  const unit = await text(h.unit);
  assert.ok(unit.includes(mac ? h.root : h.root.replaceAll("%", "%%")));
  assert.match(unit, /PATH/);
  assert.ok(!unit.includes("made-up-value"));
  assert.match(unit, mac ? /RunAtLoad/ : /WantedBy=default.target/);
  if (mac) assert.match(unit, /ExitTimeOut<\/key>\s*<integer>0<\/integer>/);
  if (!mac) assert.ok(existsSync(join(h.root, "linger")));
  assert.match(h.cli(["service", "status"]), /running enabled/);
  h.cli(["service", "stop"]);
  assert.match(h.cli(["service", "status"]), /stopped enabled/);
  h.cli(["service", "start"]);
  assert.match(h.cli(["service", "status"]), /running enabled/);
  h.cli(["service", "remove"]);
  assert.ok(!existsSync(h.unit));
  assert.ok(!existsSync(join(h.root, "running")));
  const heard = new Set<string>();
  const close = watchLogs(
    [join(h.logs, "*")],
    (path) => {
      if (path) heard.add(path);
    },
    assert.fail,
  );
  t.after(close);
  await mkdir(join(h.logs, "new"));
  const file = join(h.logs, "new", "nest.jsonl");
  await writeFile(file, "");
  // macOS can take seconds to tell of a new folder on a busy machine.
  await t.waitFor(() => assert.ok([...heard].some((name) => name.endsWith("/new/nest.jsonl"))), {
    timeout: 20_000,
  });
});

test("setup ends failed downloads with a connection check and retry", async (t) => {
  const h = await home(t);
  Object.assign(h.env, { FAIL_DOWNLOAD: "1" });
  assert.match(
    h.setup(answers, 1).trimEnd(),
    /fetch failed\nCheck your connection and available disk space, then run grovememory setup again\.$/,
  );
});

test("setup ends invalid hook settings with a repair and retry", async (t) => {
  const h = await home(t);
  await writeFile(h.hooks, "{");
  const out = h.setup(answers, 1);
  assert.doesNotMatch(out, /Optional Cloudflare|finish or repair/);
  assert.match(
    out.trimEnd(),
    /Check the JSON and permissions of Claude Code settings\.json, then run grovememory setup again\.$/,
  );
  assert.match(h.setup("", 1, true), /Claude hook is missing.*\nFeeder service is missing/);
});

test("setup ends service failures with a session check and retry", async (t) => {
  const h = await home(t);
  await writeFile(
    join(h.root, mac ? "launchctl" : "systemctl"),
    '#!/bin/sh\necho "service unavailable" >&2\nexit 1\n',
  );
  const out = h.setup(answers, 1).trimEnd();
  assert.match(
    out,
    mac
      ? /launchctl .* failed\. service unavailable/
      : /systemctl --user daemon-reload failed\. service unavailable/,
  );
  const command = mac
    ? "launchctl print gui/" + process.getuid!()
    : "systemctl --user daemon-reload";
  assert.ok(
    out.endsWith(
      "Log in as your usual user and run " + command + ", then run grovememory setup again.",
    ),
    out,
  );
});

test("setup 5 announces the model size before fetching", async (t) => {
  const h = await home(t);
  assert.match(h.setup(answers), /about 260 MB.*\nfetch models/);
  assert.doesNotMatch(h.setup(), /fetch models/);
});

test("setup 6 keeps Cloudflare optional and quotes monthly charges before account access", async (t) => {
  const h = await home(t);
  assert.match(h.setup(answers), /Optional Cloudflare.*\$5.*\$56.*month.*\$105/);
  assert.match(
    h.cli(["deploy", "--owner", "keeper@example.org"], 1),
    /Cloudflare per month.*\$5.*\$56.*\$105.*\n.*CLOUDFLARE_API_TOKEN/s,
  );
});

test("setup 7 checks without creating a home and repeats without changing working files", async (t) => {
  const h = await home(t, false);
  const out = h.cli(["setup", "--check"], 1);
  for (const part of [
    "Models key",
    "Claude logs",
    "History",
    "Daily spending limit",
    "Search models",
    "Claude hook",
    "Feeder service",
  ])
    assert.ok(out.includes(part) && out.includes("Run grovememory setup"));
  assert.ok(!existsSync(h.dir));
  assert.ok(!existsSync(join(h.root, ".claude")));
  await mkdir(h.logs, { recursive: true });
  h.setup(answers);
  const snapshot = async () =>
    Promise.all(
      (await readdir(h.root, { recursive: true }))
        .sort()
        .map(async (name) => [name, (await stat(join(h.root, name))).mtimeMs]),
    );
  const before = await snapshot();
  assert.match(h.setup("", 0, true), /Ready/);
  assert.deepEqual(await snapshot(), before);
  assert.doesNotMatch(h.setup(), /Read from now|Most to spend|Models key \(AI/);
  assert.deepEqual(await snapshot(), before);
  await rm(h.hooks);
  assert.match(h.setup("", 1, true), /Claude hook is missing/);
  assert.ok(!existsSync(h.hooks));
  h.setup();
  assert.ok(existsSync(h.hooks));
});

async function seedRecord(folder: string) {
  const ready = new Ready(folder);
  const record = new MemoryRecord(
    new LocalFolder(folder),
    testRedactor(),
    undefined,
    undefined,
    ready.changing,
  );
  for (const { receivedAt: _, ...item } of said("nest", 1)) await record.add(item);
  // The synchronous CLI would otherwise block the hook copy until the home is being removed.
  await ready.over();
  return record;
}

test("setup 8 removes only managed hooks and keeps the record until explicit erasure", async (t) => {
  const h = await home(t);
  const original = {
    theme: "dark",
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo nest" }] }] },
  };
  await writeFile(h.hooks, JSON.stringify(original));
  h.setup(answers);
  const installed = JSON.parse(await text(h.hooks));
  for (const event of ["SessionStart", "PostToolBatch", "UserPromptSubmit"])
    assert.match(installed.hooks[event].at(-1).hooks[0].command, / hook /);
  const record = await seedRecord(h.env.GROVEMEMORY_DIR);
  const searches = join(h.env.GROVEMEMORY_USAGE_DIR, "searches");
  await mkdir(searches, { recursive: true });
  const words = join(searches, crypto.randomUUID());
  await writeFile(words, "garden gate");
  h.cli(["uninstall"]);
  assert.equal(await text(words), "garden gate");
  assert.deepEqual(JSON.parse(await text(h.hooks)), original);
  assert.ok(!existsSync(h.unit));
  assert.equal((await record.items()).length, 2);
  h.cli(["uninstall", "--delete-record"]);
  assert.deepEqual(await readdir(searches), []);
  assert.deepEqual(await record.items(), []);
});

test("uninstall deletion clears the index and stale briefs without a record", async (t) => {
  const h = await home(t);
  const dir = h.env.GROVEMEMORY_INDEX_DIR;
  const embedder = new ScriptedEmbedder(64, { inputs: ["text"] });
  const search = await openSearch(h.env, { embedder });
  await search.search(said("nest", 1), "garden");
  await search.close();
  async function documents() {
    const index = await openIndex({ backend: "local", dir, fields: FIELDS, embedder });
    try {
      return (await index.status()).documents;
    } finally {
      await index.close();
    }
  }
  assert.equal(await documents(), 2);
  // Use the same offline model in the CLI, keeping GroveIndex and its storage real.
  const grove = JSON.stringify(import.meta.resolve("@clockgrove/groveindex"));
  const models = `
    export * from ${grove};
    import { ScriptedEmbedder } from ${grove};
    export const setupModel = async () => {};
    export const loadTextModel = async () => new ScriptedEmbedder(64, { inputs: ["text"] });
    export const loadReranker = async () => undefined;
  `;
  const preload = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(name, context, next) {
      if (name === "@clockgrove/groveindex")
        return { shortCircuit: true, url: "data:text/javascript,${encodeURIComponent(models)}" };
      return next(name, context);
    } });
  `;
  h.env.NODE_OPTIONS += " --import=data:text/javascript," + encodeURIComponent(preload);
  const briefs = h.env.GROVEMEMORY_BRIEF_DIR;
  await mkdir(briefs);
  await writeFile(
    join(briefs, "everywhere.json"),
    JSON.stringify({
      by: "w",
      lines: [{ ids: ["nest"], text: "garden gate" }],
      asSaid: [],
    }),
  );
  await writeFile(join(briefs, "draft.tmp"), "garden gate");
  const out = h.cli(["uninstall", "--delete-record"]);
  assert.equal(await documents(), 0);
  assert.deepEqual(await readdir(briefs), []);
  assert.ok(!existsSync(h.env.GROVEMEMORY_DIR));
  assert.doesNotMatch(out, /Record erased/);
});

test("uninstall deletion reports no items on repeat", async (t) => {
  const h = await home(t);
  const args = ["uninstall", "--delete-record"];
  await seedRecord(h.env.GROVEMEMORY_DIR);
  assert.match(h.cli(args), /Record erased/);
  assert.match(h.cli(args), /No record items to erase/);
});

test("uninstall deletion reports each failed store without a record", async (t) => {
  const h = await home(t);
  const args = ["uninstall", "--delete-record"];
  await mkdir(h.dir);
  await writeFile(h.env.GROVEMEMORY_BRIEF_DIR, "blocked");
  await writeFile(h.env.GROVEMEMORY_INDEX_DIR, "blocked");
  const error = h.cli(args, 1);
  assert.match(error, /Could not clear briefs/);
  assert.match(error, /Could not clear search index/);
  assert.doesNotMatch(error, /Record erased/);
});

test("setup 1 distinguishes refused keys from unreachable providers", async (t) => {
  const h = await home(t);
  for (const prefix of ["", "sk-or-"]) {
    const rejected = h.setup(prefix + "refused\n", 1);
    assert.match(rejected, /key refused/);
    assert.match(rejected.trimEnd(), /Run grovememory setup again with another key\.$/);
    assert.doesNotMatch(rejected, /Ready/);
    assert.ok(!existsSync(h.settings));
    assert.match(h.setup(prefix + "offline\n", 1), /key unreachable/);
  }
  h.setup("sk-or-example\nnow\n2\n");
  const file = join(h.settings, "openrouter-key");
  await writeFile(file, "sk-or-refused\n");
  assert.match(h.setup("", 1, true), /openrouter-key refused/);
  assert.equal(await text(file), "sk-or-refused\n");
  assert.match(h.setup("sk-or-replaced\n"), /Ready/);
  assert.equal(await text(file), "sk-or-replaced\n");
});

test("setup 1 recommends the available package manager", async (t) => {
  const h = await home(t);
  h.env.PATH = h.root;
  for (const name of ["git", "gh"]) await rm(join(h.root, name));
  for (const [name, hint] of [
    ["dnf", "dnf install gh"],
    ["pacman", "pacman -S github-cli"],
    ["zypper", "zypper install gh"],
  ] as const) {
    const file = join(h.root, name);
    await writeFile(file, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    assert.ok(h.setup("", 1, true).includes(hint));
    await rm(file);
  }
  assert.match(h.setup("", 1, true), /https:\/\/cli.github.com/);
});

test("setup 4 carries GitHub configuration into the service", async (t) => {
  const h = await home(t);
  Object.assign(h.env, { XDG_CONFIG_HOME: join(h.root, ".config") });
  h.setup(answers);
  assert.match(await text(h.unit), /GH_CONFIG_DIR.*\.config\/gh/s);
  Object.assign(h.env, { GH_CONFIG_DIR: join(h.root, "custom-gh") });
  h.setup();
  assert.match(await text(h.unit), /GH_CONFIG_DIR.*custom-gh/s);
});

test("setup 6 quotes the configured container size in both commands", async (t) => {
  const h = await home(t);
  const config = `
    import fs from "node:fs/promises";
    import {syncBuiltinESMExports} from "node:module";
    const read = fs.readFile;
    fs.readFile = async (path,...args) => {
      const value = await read(path,...args);
      return String(path).endsWith("wrangler.jsonc") ? value.replace("standard-3","standard-4") : value;
    };
    syncBuiltinESMExports();
  `;
  h.env.NODE_OPTIONS += " --import=data:text/javascript," + encodeURIComponent(config);
  assert.match(h.setup(answers), /Optional Cloudflare.*\$83.*\$210/);
  assert.match(
    h.cli(["deploy", "--owner", "keeper@example.org"], 1),
    /Cloudflare per month.*\$83.*\$210/,
  );
});

test("setup 7 preserves a working service across shells and repairs its PATH", async (t) => {
  const h = await home(t);
  const env: NodeJS.ProcessEnv = h.env;
  env.GROVEMEMORY_SERVER = "https://nest.example.org";
  h.setup(answers);
  delete env.GROVEMEMORY_SERVER;
  h.env.PATH = "/other:" + h.env.PATH;
  if (!mac)
    await writeFile(
      h.unit,
      (await text(h.unit))
        .replace("[Service]", "[Service]\nMemoryMax=3G")
        .replace(
          '"GROVEMEMORY_SERVER=https://nest.example.org"',
          "GROVEMEMORY_SERVER=https://nest.example.org",
        ),
    );
  const before = await stat(h.unit);
  assert.match(h.setup("", 0, true), /Ready/);
  h.setup();
  assert.equal((await stat(h.unit)).ino, before.ino);
  await writeFile(
    h.unit,
    (await text(h.unit)).replace(h.env.PATH.slice(7).replaceAll("%", mac ? "%" : "%%"), "/missing"),
  );
  assert.match(h.setup("", 1, true), /Feeder service is missing/);
  h.setup();
  const repaired = await text(h.unit);
  assert.match(repaired, /nest.example.org/);
  assert.match(repaired, /\/other:/);
  if (!mac) assert.match(repaired, /MemoryMax=3G/);
});

test("setup 7 keeps linked Claude settings and their mode through uninstall", async (t) => {
  const h = await home(t);
  const target = join(h.root, "managed");
  await writeFile(target, '{"theme":"dark"}');
  await chmod(target, 0o640);
  await symlink("../managed", h.hooks);
  h.setup(answers);
  assert.match(await text(target), /GROVEMEMORY_MANAGED/);
  assert.equal((await stat(target)).mode & 0o777, 0o640);
  h.cli(["uninstall"]);
  assert.ok((await lstat(h.hooks)).isSymbolicLink());
  assert.deepEqual(JSON.parse(await text(target)), { theme: "dark", hooks: {} });
  assert.equal((await stat(target)).mode & 0o777, 0o640);
});

for (const moved of [false, true]) {
  test(
    moved
      ? "uninstall leaves a silent plugin with moved settings"
      : "uninstall leaves a silent plugin even with a connected session",
    async (t) => {
      const h = await home(t);
      if (moved) h.env.GROVEMEMORY_CONFIG_DIR = join(h.root, "moved");
      h.setup(answers);
      h.cli(["connect", "on", "orchard"]);
      const out = h.cli(["uninstall"]);
      const pluginEnv: NodeJS.ProcessEnv = { ...h.env, CLAUDE_PLUGIN_ROOT: process.cwd() };
      if (moved) delete pluginEnv.GROVEMEMORY_CONFIG_DIR;
      assert.doesNotMatch(await text(h.hooks), /GROVEMEMORY_MANAGED/);
      await symlink(process.execPath, join(h.root, "node"));
      // Every model call would first have to start the CLI. Record even a silent dispatch.
      await writeFile(join(h.root, "grovememory"), "#!/bin/sh\ntouch dispatched\n", {
        mode: 0o700,
      });
      const hooks = JSON.parse(await text("hooks/hooks.json")).hooks;
      const before = await readdir(h.root, { recursive: true });
      for (const event of ["SessionStart", "UserPromptSubmit"]) {
        const result = spawnSync("/bin/sh", ["-c", hooks[event][0].hooks[0].command], {
          cwd: h.root,
          env: pluginEnv,
          input: JSON.stringify({
            session_id: "orchard",
            hook_event_name: event,
            source: "startup",
            prompt: "How is the orchard?",
          }),
          encoding: "utf8",
        });
        assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
        assert.deepEqual(await readdir(h.root, { recursive: true }), before);
      }
      const flags = [h.settings, h.env.GROVEMEMORY_CONFIG_DIR].map((dir) =>
        join(dir, "uninstalled"),
      );
      for (const flag of flags) assert.ok(existsSync(flag));
      assert.equal(out.includes("settings/uninstalled"), moved);
      assert.match(h.setup(), /Ready/);
      for (const flag of flags) assert.ok(!existsSync(flag));
    },
  );
}

test("uninstall reports inaccessible folders but skips absent ones", async (t) => {
  const h = await home(t);
  const loop = join(h.root, "loop");
  await symlink(loop, loop);
  Object.assign(h.env, { GROVEINDEX_MODELS: join(loop, "models") });
  const out = h.cli(["uninstall"]);
  assert.match(out, /Search models \(size unavailable\): rm -ri -- '.*\/loop\/models'/);
  assert.doesNotMatch(out, /Usage data/);
});

test("uninstall reports retained data folders with sizes and quoted removal commands", async (t) => {
  const h = await home(t);
  const folders = [
    ["Search models", join(h.dir, "models")],
    ["Usage data", h.env.GROVEMEMORY_USAGE_DIR],
    ["Briefs", h.env.GROVEMEMORY_BRIEF_DIR],
    ["Cache", h.env.GROVEMEMORY_CACHE_DIR],
    ["Search index", h.env.GROVEMEMORY_INDEX_DIR],
    ["Record", h.env.GROVEMEMORY_DIR],
  ] as const;
  for (const [name, folder] of folders) {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "sample"), name);
  }
  const out = h.cli(["uninstall"]);
  for (const [name, folder] of folders) {
    assert.ok(
      out.includes(
        `${name} (${name.length} bytes): rm -ri -- '${folder.replaceAll("'", "'\\''")}'`,
      ),
      out,
    );
    assert.equal(await text(join(folder, "sample")), name);
  }
  assert.ok(!out.includes(".claude"));
  const moved = join(h.root, "other-models");
  await mkdir(moved);
  Object.assign(h.env, { GROVEINDEX_MODELS: moved });
  assert.match(h.cli(["uninstall"]), /Search models \(0 bytes\): rm -ri -- .*other-models'/);
});

test("uninstall lists remaining settings by size and how to remove each part", async (t) => {
  const h = await home(t);
  await mkdir(join(h.settings, "nested"), { recursive: true });
  await writeFile(join(h.settings, "nested", "choice"), "tree");
  await symlink(h.settings, join(h.settings, "link"));
  const out = h.cli(["uninstall"]);
  assert.match(
    out,
    /What remains:\nClaude Code plugin: \/plugin uninstall grovememory@grovememory\nnpm package: npm uninstall --global @clockgrove\/grovememory\nSettings and keys \(4 bytes\).*rm -ri -- /,
  );
  assert.ok(out.includes("'" + h.settings.replaceAll("'", "'\\''") + "'"));
  assert.equal(out.includes("after logout"), !mac);
  assert.equal(out.includes("loginctl disable-linger"), !mac);
});

test("denied linger and service removal still leave no managed hook", { skip: mac }, async (t) => {
  const h = await home(t);
  await writeFile(join(h.root, "loginctl"), '#!/bin/sh\necho "linger denied" >&2\nexit 1\n');
  const failure = h.setup(answers, 1);
  assert.match(failure, /enable-linger failed.*linger denied/);
  assert.match(failure, /service would stop at logout/);
  assert.ok(
    failure.includes(
      `sudo loginctl enable-linger ${userInfo().username}, then run grovememory setup again.`,
    ),
  );
  assert.match(await text(h.hooks), /GROVEMEMORY_MANAGED/);
  await writeFile(join(h.root, "systemctl"), '#!/bin/sh\necho "access denied" >&2\nexit 1\n');
  const out = h.cli(["uninstall"], 1);
  assert.match(
    out,
    /remove the service.*systemctl --user disable --now grovememory.service failed.*access denied/,
  );
  assert.match(out, /What remains/);
  assert.doesNotMatch(await text(h.hooks), /GROVEMEMORY_MANAGED/);
  assert.ok(existsSync(h.unit));
});

test("take-down directs setup to resume local reading even with a stale export", async (t) => {
  const h = await home(t);
  const env: NodeJS.ProcessEnv = h.env;
  env.GROVEMEMORY_SERVER = "https://nest.example.org";
  h.setup(answers);
  const original = await text(h.unit);
  assert.match(original, /nest.example.org/);
  if (!mac)
    await writeFile(
      h.unit,
      original.replace(
        "[Service]",
        '[Service]\nEnvironment=EXTRA=one GROVEMEMORY_SERVER=https://old.example.org "SECOND=two words"',
      ),
    );
  const cloud = await fakeCloudflare();
  t.after(() => cloud.stop());
  const lines: string[] = [];
  await takeDown({
    account: await openAccount(cloud.env),
    folder: h.settings,
    wrangler: async () => "[]",
    ask: async () => "keep",
    say: (line) => lines.push(line),
  });
  assert.match(lines.join("\n"), /grovememory setup.*this computer alone/);
  assert.match(h.setup("", 1, true), /^Feeder service is missing or invalid\.$/m);
  assert.match(h.setup(), /Ready/);
  const unit = await text(h.unit);
  assert.doesNotMatch(unit, /GROVEMEMORY_SERVER|nest.example.org/);
  if (!mac) assert.match(unit, /Environment=EXTRA=one "SECOND=two words"/);
  assert.match(unit, /feed/);
  assert.match(unit, /--max-usd-a-day/);
  assert.ok(existsSync(join(h.root, "running")));
  delete env.GROVEMEMORY_SERVER;
  assert.match(h.setup("", 0, true), /Ready/);
});

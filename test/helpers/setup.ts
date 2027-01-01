import { fakeCard } from "./rerank.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

const mac = process.platform === "darwin";
// Only external programs and the large model download stand in for the owner's system.
export async function home(t: TestContext, withLogs = true) {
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
    NODE_OPTIONS:
      "--import=data:text/javascript," + encodeURIComponent(providers) + " " + fakeCard(),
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
  "--user restart"*) touch restarted running ;;
  bootout*) touch restarted; rm -f running ;;
  "--user start"*|bootstrap*|kickstart*) touch running ;;
  "--user stop"*) rm -f running ;;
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
  const setup = (input = "", expected = 0, check = false, interactive = false) =>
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
    }, ${interactive ? "undefined" : '"decisions"'})) process.exitCode=1;
  `,
      ],
      input,
      expected,
    );
  return { root, dir, env, logs, hooks, settings, config, unit, cli, setup };
}

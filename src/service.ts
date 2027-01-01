import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { VERSION } from "./version.ts";
import { socketPath } from "./rerank-config.ts";
import { packed, release } from "./parts.ts";
import { cli, environment, read, save, settings } from "./installation.ts";

const mac = process.platform === "darwin";
const label = "com.clockgrove.grovememory";
const domain = "gui/" + process.getuid!();
const target = domain + "/" + label;
const unit = "grovememory.service";
const path = mac
  ? join(homedir(), "Library/LaunchAgents", label + ".plist")
  : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd/user", unit);

function run(program: string, args: string[], required = true, input?: string) {
  const options = {
    // Terminal interrupts during a restart are handled by the CLI.
    detached: program === "launchctl",
    encoding: "utf8",
    input,
    stdio: "pipe",
  } as const;
  const result = spawnSync(program, args, options);
  if (result.status === 0) return result.stdout;
  if (program === "launchctl" && args[0] === "bootout" && result.status === 36) return undefined; // Operation now in progress
  if (required)
    throw new Error(
      [program, ...args].join(" ") +
        " failed. " +
        (result.stderr?.trim() || result.error?.message || ""),
    );
  return undefined;
}
const system = (...args: string[]) => run("systemctl", ["--user", ...args]);
const launch = (...args: string[]) => run("launchctl", args);
const linger = () =>
  run(
    "loginctl",
    ["show-user", String(process.getuid!()), "-p", "Linger", "--value"],
    false,
  )?.trim() === "yes";
function loaded() {
  return run("launchctl", ["print", target], false);
}
async function bootout() {
  if (loaded() === undefined) return;
  launch("bootout", target);
  // Even a successful bootout can return while the feeder saves its last batch.
  if (loaded() === undefined) return;
  console.error("Waiting for the feeder to finish its current batch and stop.");
  do {
    await delay(250);
  } while (loaded() !== undefined);
}
function running() {
  return mac
    ? loaded()?.includes("state = running")
    : run("systemctl", ["--user", "is-active", "--quiet", unit], false) !== undefined;
}
function enabled() {
  return mac
    ? !launch("print-disabled", domain)?.includes('"' + label + '" => disabled')
    : run("systemctl", ["--user", "is-enabled", unit], false)?.trim() === "enabled" && linger();
}

function usable(path: string | undefined, searchOnly: boolean) {
  const dirs = path?.split(":");
  return (
    dirs?.every(isAbsolute) &&
    (searchOnly ? ["git"] : ["git", "gh"]).every((tool) =>
      dirs.some((dir) => {
        try {
          const file = join(dir, tool);
          accessSync(file, constants.X_OK);
          return statSync(file).isFile();
        } catch {
          return false;
        }
      }),
    )
  );
}

// Setup writes one assignment per line, but an owner can group several.
function withoutServer(line: string) {
  const prefix = "Environment=";
  if (!line.startsWith(prefix) || !line.includes("GROVEMEMORY_SERVER=")) return [line];
  const pairs = line.slice(prefix.length).match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/g) ?? [];
  const keep = pairs.filter((pair) => !/^["']?GROVEMEMORY_SERVER=/.test(pair));
  return keep.length ? [prefix + keep.join(" ")] : [];
}

export async function expectedService(
  since: string | undefined,
  limit: number | undefined,
  roots: string[],
) {
  const local = (await read(join(settings, "local-only"))) !== undefined;
  return definition(since, limit, await read(path), local, roots);
}

export function definition(
  since: string | undefined,
  limit: number | undefined,
  current = "",
  local = false,
  roots: string[] = [],
) {
  const searchOnly = since === undefined;
  if (searchOnly) local = true;
  const args = [
    process.execPath,
    packed && !searchOnly ? join(release("decisions"), "dist/src/grovememory.js") : cli,
    "feed",
    ...(searchOnly
      ? ["--search-only"]
      : [...(since === "all" ? ["--all"] : ["--since", since]), "--max-usd-a-day", String(limit)]),
    ...roots,
  ];
  const plist =
    mac && current && run("plutil", ["-convert", "json", "-o", "-", "-"], false, current);
  const job = plist ? JSON.parse(plist) : {};
  const prior = job?.EnvironmentVariables ?? {};
  const server = !local && process.env.GROVEMEMORY_SERVER;
  if (local) delete prior.GROVEMEMORY_SERVER;
  const env: Record<string, string> = {
    ...prior,
    ...environment,
    // The search-only command keeps its path across global npm updates. Restart
    // before the old feeder tries to load its scorer from a retired release.
    ...(searchOnly && { GROVEMEMORY_FEEDER_VERSION: VERSION }),
    ...(server && { GROVEMEMORY_SERVER: server }),
    PATH: usable(prior.PATH, searchOnly)
      ? prior.PATH
      : process.env.PATH!.split(":").filter(isAbsolute).join(":"),
  };
  if (mac)
    return run(
      "plutil",
      ["-convert", "xml1", "-o", "-", "-"],
      true,
      JSON.stringify({
        ...job,
        Label: label,
        ExitTimeOut: 0,
        ProgramArguments: args,
        EnvironmentVariables: env,
        RunAtLoad: true,
        KeepAlive: { SuccessfulExit: false },
      }),
    )!;
  const escape = (value: string) => JSON.stringify(value.replaceAll("%", "%%"));
  const command =
    "ExecStart=" + args.map((arg) => escape(arg.replaceAll("$", () => "$$"))).join(" ");
  const variables = (values: Record<string, string>) =>
    Object.entries(values).map(([k, v]) => "Environment=" + escape(k + "=" + v));

  // Update the managed directives in place. Keep owner settings such as MemoryMax
  // and an existing server when setup runs from a shell without one.
  if (
    /^\[Service\]$/m.test(current) &&
    /^ExecStart=/m.test(current) &&
    /^WantedBy=default.target$/m.test(current)
  ) {
    if (local) current = current.split("\n").flatMap(withoutServer).join("\n");
    const lines = current.split("\n").map((line) => {
      if (line.startsWith("ExecStart=")) return command;
      if (line === "Restart=always") return "Restart=on-failure";
      if (line.startsWith("TimeoutStopSec=")) return "TimeoutStopSec=infinity";
      if (!line.startsWith("Environment=")) return line;
      const value = line.slice("Environment=".length);
      let pair = value;
      if (value.startsWith('"')) {
        try {
          pair = JSON.parse(value);
        } catch {
          return line;
        }
      }
      const key = pair.split("=", 1)[0]!;
      if (!Object.hasOwn(env, key)) return line;
      const old = pair.slice(key.length + 1).replaceAll("%%", "%");
      const wanted = env[key]!;
      delete env[key];
      if (key === "PATH" && usable(old, searchOnly)) return line;
      if (old === wanted) return line;
      // Preserve a hand-written line containing multiple assignments. A later
      // assignment overrides just the variable managed by setup.
      if (pair === value && /\s+\w+=/.test(value)) {
        env[key] = wanted;
        return line;
      }
      return "Environment=" + escape(key + "=" + wanted);
    });
    const add = variables(env);
    if (!lines.includes("TimeoutStopSec=infinity")) add.push("TimeoutStopSec=infinity");
    lines.splice(lines.lastIndexOf(command) + 1, 0, ...add);
    return lines.join("\n");
  }
  return `[Unit]
Description=GroveMemory feeder
[Service]
${variables(env).join("\n")}
${command}
TimeoutStopSec=infinity
Restart=on-failure
RestartSec=10
[Install]
WantedBy=default.target
`;
}

export class LingerError extends Error {}

function start() {
  if (mac) {
    if (!enabled()) launch("enable", target);
    if (loaded() === undefined) launch("bootstrap", domain, path);
    else if (!running()) launch("kickstart", target);
  } else {
    if (!linger()) {
      try {
        run("loginctl", ["enable-linger"]);
      } catch (error) {
        throw new LingerError(
          (error as Error).message +
            "\nWithout lingering the feeder service would stop at logout.\n" +
            `Run sudo loginctl enable-linger ${userInfo().username}, then run grovememory setup again.`,
        );
      }
    }
    if (!enabled()) system("enable", unit);
    system("start", unit);
  }
}

function scoringAvailable() {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ path: socketPath });
    function finish(available: boolean) {
      socket.destroy();
      resolve(available);
    }
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(1500, () => finish(false));
  });
}

// Once bootout starts, launchd cannot restart the job until we bootstrap it.
async function restartMacFeeder(definition?: string) {
  const signals = ["SIGINT", "SIGHUP", "SIGTERM"] as const;
  let interrupted: NodeJS.Signals | undefined;
  function defer(signal: NodeJS.Signals) {
    interrupted ??= signal;
  }
  for (const signal of signals) process.on(signal, defer);
  try {
    await bootout();
    if (definition !== undefined) await save(path, definition);
    start();
  } finally {
    for (const signal of signals) process.off(signal, defer);
    if (interrupted) process.kill(process.pid, interrupted);
  }
}

// An update can replace the global CLI without changing the installed command.
export async function restartRunningFeeder() {
  if ((await read(path)) === undefined || !running() || (await scoringAvailable())) return;
  if (mac) await restartMacFeeder();
  else system("restart", unit);
}

export async function service(action: string, expected?: string) {
  const current = await read(path);
  if (action === "check")
    return current !== undefined && current === expected && enabled() && !!running();
  if (action === "install" && expected) {
    if (current !== expected) {
      if (mac) {
        await restartMacFeeder(expected);
        return true;
      }
      await save(path, expected);
      system("daemon-reload");
      if (running()) system("stop", unit);
    }
    if (!enabled() || !running()) start();
    return true;
  }
  if (current === undefined) {
    if (action === "remove") return true;
    if (action === "status") return false;
    throw new Error("Service missing. Run grovememory setup.");
  }
  switch (action) {
    case "status":
      console.log(running() ? "running" : "stopped", enabled() ? "enabled" : "disabled");
      break;
    case "start":
      start();
      break;
    case "stop":
      if (mac) {
        await bootout();
      } else system("stop", unit);
      break;
    case "remove":
      if (mac) {
        await bootout();
      } else system("disable", "--now", unit);
      await rm(path);
      if (!mac) system("daemon-reload");
      break;
    default:
      throw new Error("Use grovememory service status|stop|start|remove");
  }
  return true;
}

if (import.meta.main) {
  const [action, ...extra] = process.argv.slice(2);
  if (!action || extra.length || !["status", "start", "stop", "remove"].includes(action))
    throw new Error("Use grovememory service status|stop|start|remove");
  if (!(await service(action))) {
    console.error("Run grovememory setup to install the feeder service.");
    process.exitCode = 1;
  }
}

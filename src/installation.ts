import { antigravityHooks } from "./antigravity.ts";
import { writeWhole } from "./whole-file.ts";
import { lstat, mkdir, readFile, realpath, rmdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { quote } from "./session-help.ts";
import { type Agent, copilotEvents, searchAgents } from "./agents.ts";

export const settings = process.env.GROVEMEMORY_CONFIG_DIR!;
export const cli = join(import.meta.dirname, "grovememory" + extname(import.meta.filename));
export const environment = Object.fromEntries(
  [
    "GROVEMEMORY_DIR",
    "GROVEMEMORY_CONFIG_DIR",
    "GROVEMEMORY_INDEX_DIR",
    "GROVEMEMORY_USAGE_DIR",
    "GROVEMEMORY_BRIEF_DIR",
    "GROVEMEMORY_CACHE_DIR",
    "GROVEINDEX_STATE",
    "GROVEINDEX_MODELS",
    "GROVEMEMORY_TIME_ZONE",
    "GH_CONFIG_DIR",
    "CODEX_HOME",
    "COPILOT_HOME",
    "XDG_DATA_HOME",
    ...searchAgents.flatMap((agent) => agent.environment),
  ].flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : [])),
);

if (!environment.GH_CONFIG_DIR && process.env.XDG_CONFIG_HOME)
  environment.GH_CONFIG_DIR = join(process.env.XDG_CONFIG_HOME, "gh");

// Claude may start without the settings override carried by the managed hook.
export function uninstallFlags() {
  const folders = new Set([resolve(settings), join(homedir(), ".grovememory", "settings")]);
  return [...folders].map((folder) => join(folder, "uninstalled"));
}

export async function read(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export async function save(path: string, text: string, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeWhole(path, text, { exactMode: mode });
}

type Handler = {
  type?: string;
  command?: string;
  timeout?: number;
  additionalContextLimit?: number;
};
type Group = { hooks: Handler[] };
type Mode = "install" | "check" | "remove";

function copilotHooks(
  hooks: Record<string, { type?: string; bash?: string }[]>,
  mode: Mode,
  marker: string,
  command: string,
) {
  let changed = false;
  for (const event of copilotEvents.keys()) {
    const handlers = hooks[event] ?? [];
    const owned = handlers.filter((h) => h.type === "command" && h.bash?.startsWith(marker));
    const wanted = {
      type: "command",
      bash: marker + "GROVEMEMORY_COPILOT_EVENT=" + event + " " + command,
      timeoutSec: 15,
    };
    if (mode === "remove" ? !owned.length : isDeepStrictEqual(owned, [wanted])) continue;
    changed = true;
    const kept = handlers.filter((h) => !owned.includes(h));
    if (mode !== "remove") kept.push(wanted);
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  return changed;
}

export async function hook(
  { file, marker, afterTools, binary, additionalContextLimit }: Agent,
  mode: Mode,
  roots: string[] = [],
) {
  const link = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const path = link?.isSymbolicLink() ? await realpath(file) : file;
  const original = await read(path);
  const config = JSON.parse(original ?? "{}");
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Expected an object in " + path);
  const vars = Object.entries(environment)
    .map(([k, v]) => k + "=" + quote(v))
    .join(" ");
  const run = [vars, quote(process.execPath), quote(cli), "hook", ...roots.map(quote)].join(" ");
  let changed;
  if (binary === "agy") changed = antigravityHooks(config, mode, run);
  else {
    const hooks = (config.hooks ??= {});
    if (typeof hooks !== "object" || Array.isArray(hooks))
      throw new Error("Invalid hooks in " + path);
    if (binary === "copilot") {
      if (config.version !== undefined && config.version !== 1 && mode !== "remove")
        throw new Error("Unsupported hook version in " + path);
      changed = copilotHooks(hooks, mode, marker, run);
      if (mode !== "remove" && config.version === undefined) {
        config.version = 1;
        changed = true;
      }
    } else if (afterTools)
      changed = groupedHooks(hooks, mode, marker, marker + run, afterTools, additionalContextLimit);
    else throw new Error("Missing hook event");
  }
  const { hooks: left, version: _, ...other } = config;
  const empty =
    binary === "agy"
      ? !Object.keys(config).length
      : !Object.keys(left).length && !Object.keys(other).length;
  // Codex and Copilot have a file for hooks alone. Claude Code's settings stay, and so does a link.
  if (changed && mode === "remove" && empty && binary !== "claude" && path === file) {
    await unlink(path);
    if (binary === "copilot") await rmdir(dirname(path)).catch(() => {}); // it holds other hooks
  } else if (changed && mode !== "check")
    await save(
      path,
      JSON.stringify(config, null, 2) + "\n",
      original === undefined ? 0o600 : (await stat(path)).mode & 0o777,
    );
  return !changed;
}

function groupedHooks(
  hooks: Record<string, Group[]>,
  mode: Mode,
  marker: string,
  command: string,
  afterTools: string,
  additionalContextLimit?: number,
) {
  let changed = false;
  for (const event of ["SessionStart", "UserPromptSubmit", afterTools]) {
    const groups = hooks[event] ?? [];
    const owned = (h: Handler) => h.type === "command" && h.command?.startsWith(marker);
    const found = groups.flatMap((g) => g.hooks).filter(owned);
    if (
      mode === "remove"
        ? !found.length
        : found.length === 1 &&
          found[0]?.command === command &&
          found[0].timeout === 15 &&
          found[0].additionalContextLimit === additionalContextLimit
    )
      continue;
    changed = true;
    const kept = groups.flatMap((group) => {
      if (!group.hooks.some(owned)) return [group];
      const other = group.hooks.filter((h) => !owned(h));
      return other.length ? [{ ...group, hooks: other }] : [];
    });
    if (mode !== "remove")
      kept.push({ hooks: [{ type: "command", command, timeout: 15, additionalContextLimit }] });
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  return changed;
}

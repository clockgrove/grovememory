import { writeWhole } from "./whole-file.ts";
import { lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { quote } from "./session-help.ts";
import type { Agent } from "./agents.ts";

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
export async function hook(
  { file, marker, afterTools, additionalContextLimit }: Agent,
  mode: "install" | "check" | "remove",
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
  const hooks: Record<string, Group[]> = (config.hooks ??= {});
  if (typeof hooks !== "object" || Array.isArray(hooks))
    throw new Error("Invalid hooks in " + path);
  const vars = Object.entries(environment)
    .map(([k, v]) => k + "=" + quote(v))
    .join(" ");
  const command =
    marker + [vars, quote(process.execPath), quote(cli), "hook", ...roots.map(quote)].join(" ");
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
  if (changed && mode !== "check")
    await save(
      path,
      JSON.stringify(config, null, 2) + "\n",
      original === undefined ? 0o600 : (await stat(path)).mode & 0o777,
    );
  return !changed;
}

/** Hears from the system when a session log is new or grows, in the places that `filesOf` reads. */
import {
  accessSync,
  constants,
  type FSWatcher,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
  watch,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { isOpenCodeRoot, openCodeDatabase } from "./opencode.ts";
import { searchRoots } from "./agents.ts";
import { terminalChanges } from "./antigravity-entries.ts";
import { logChild, type LogLevel, unavailableFolder } from "./logs.ts";

/** On macOS each new watch starts all the others again, and what changes in that moment is missed. So one
 * watch hears of the whole tree there. */
const deep = process.platform === "darwin";

/**
 * Calls `changed` with the path of each log that changes, or without one when the system does not say
 * which. `failed` hears when a folder can no longer be watched. Gives back what ends it.
 *
 * A change can be missed, as when too many come at once, so each log is to be read from where it was
 * last read to its end.
 */
export function watchLogs(
  folders: string[],
  changed: (path?: string) => void,
  failed: (error: Error) => void,
  history = false,
): () => void {
  /** Without a watcher of its own, a folder is in a tree that is watched. */
  const watchers = new Map<string, FSWatcher | undefined>();
  const indexes = new Map<string, FSWatcher>();
  const pending = new Map<string, { level: LogLevel; inTree: boolean }>();
  let retry: NodeJS.Timeout | undefined;
  const forget = (folder: string) => {
    if (!watchers.has(folder) && !pending.has(folder)) return;
    for (const path of [...watchers.keys(), ...pending.keys()]) {
      if (path === folder || path.startsWith(folder + sep)) {
        watchers.get(path)?.close();
        watchers.delete(path);
        pending.delete(path);
      }
    }
  };
  const hear = (path: string, listener: (name: string | null) => void) => {
    const watcher = watch(path, { recursive: deep }, (_, name) => listener(name));
    watcher.on("error", failed);
    watchers.set(path, watcher);
  };

  const inspect = (folder: string, level: LogLevel, name: string, notify: boolean) => {
    const child = logChild(level, name, history);
    if (!child) return;
    const path = join(folder, name);
    try {
      const entry = lstatSync(path, { throwIfNoEntry: false });
      const linked = entry?.isSymbolicLink();
      const target = linked ? statSync(path) : entry;
      if (child === "log") {
        if (!target?.isFile()) return forget(path);
        // Writes through a link don't change anything in the containing directory.
        if (linked && !watchers.has(path)) hear(path, () => changed(path));
        if (notify) changed(path);
      } else if (target?.isDirectory()) {
        // A link took the place of a folder: the watch of the tree does not reach where it leads.
        if (deep && linked && !watchers.get(path)) forget(path);
        visit(path, child, notify, deep && !linked);
      } else forget(path);
    } catch (error) {
      if (!unavailableFolder(error)) throw error;
    }
  };
  /** Takes `name` from the watched folder down to the first folder that is new, or to the end. */
  const follow = (folder: string, level: LogLevel, name: string) => {
    const cut = name.indexOf(sep);
    const first = cut < 0 ? name : name.slice(0, cut);
    const child = logChild(level, first, history);
    const path = join(folder, first);
    if (cut < 0 || !child || child === "log" || !watchers.has(path))
      inspect(folder, level, first, true);
    else follow(path, child, name.slice(cut + 1));
  };

  const visit = (given: string, level: LogLevel, arriving: boolean, inTree = false) => {
    let folder = given;
    try {
      if (
        level === "history-root" ||
        level === "root" ||
        level === "projects" ||
        level === "brain" ||
        level === "sessions" ||
        level === "session-state"
      )
        folder = realpathSync(given);
      if ((level === "brain" || (history && level === "sessions")) && !indexes.has(folder)) {
        const parent = dirname(folder);
        const notify =
          level === "brain"
            ? terminalChanges(
                folder,
                (path) => {
                  if (indexes.has(folder)) changed(path);
                },
                failed,
              )
            : (name: string | null) => {
                if (name === "session_index.jsonl") changed(join(parent, name));
              };
        const watcher = watch(parent, (_, name) => notify(name));
        watcher.on("error", failed);
        indexes.set(folder, watcher);
      }
      if (watchers.has(folder)) return;
      accessSync(folder, constants.R_OK | constants.X_OK);
      if (inTree) watchers.set(folder, undefined);
      else hear(folder, (name) => (name === null ? changed() : follow(folder, level, name)));
      // Install the watch before listing: a new project may already contain its first log.
      for (const name of readdirSync(folder)) inspect(folder, level, name, arriving);
    } catch (error) {
      if (!unavailableFolder(error)) throw error;
      forget(folder);
      pending.set(given, { level, inTree });
      retry ??= setTimeout(revisit, 1000);
    }
  };
  function revisit() {
    retry = undefined;
    for (const [folder, { level, inTree }] of [...pending]) {
      pending.delete(folder);
      try {
        visit(folder, level, true, inTree);
      } catch (error) {
        failed(error as Error);
      }
    }
  }
  const extra = history ? searchRoots() : [];
  for (const given of folders) {
    if (isOpenCodeRoot(given)) {
      if (history && statSync(given, { throwIfNoEntry: false })?.isDirectory()) {
        const watcher = watch(given, (_, name) => {
          if (!name || name === "opencode.db" || name === "opencode.db-wal")
            changed(openCodeDatabase(given));
        });
        watcher.on("error", failed);
        watchers.set(given, watcher);
      }
      continue;
    }
    const level = basename(given);
    if (extra.includes(given)) visit(given, "history-root", false);
    else if (level === "*") visit(dirname(given), "projects", false);
    else
      visit(
        given,
        level === "brain" || level === "sessions" || level === "session-state" ? level : "root",
        false,
      );
  }
  return () => {
    clearTimeout(retry);
    pending.clear();
    for (const watcher of watchers.values()) watcher?.close();
    watchers.clear();
    for (const watcher of indexes.values()) watcher.close();
    indexes.clear();
  };
}

import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { isMainThread } from "node:worker_threads";
/** Where the record's files are kept. */
import { draftOf } from "./whole-file.ts";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  watch,
} from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

/** Paths are relative and use `/`. */
export interface Storage {
  /**
   * Writes a new file, whole or not at all. False when the path is taken: of several processes
   * creating one path, one gets true.
   */
  create(path: string, text: string): Promise<boolean>;
  /**
   * Puts another text in a file's place, whole or not at all. In the record, only for redacting an
   * item again.
   */
  replace(path: string, text: string): Promise<void>;
  /**
   * Adds to the end of a file, which is made when there is none. Of several processes that add to one
   * file at once, none loses what another added. Never for the record. In a bucket each addition is a
   * file of its own beside it, so read what `list` gives.
   */
  append(path: string, text: string): Promise<void>;
  /** Deletes a file, or nothing when there is none. In the record, only for erasing. */
  remove(path: string): Promise<void>;
  /** Undefined when there is no such file. */
  read(path: string): Promise<string | undefined>;
  /** Identity of a local file for disposable copies. */
  stamp?(path: string): string | undefined;
  /** The path of every file under a folder, sorted. */
  list(folder: string): Promise<string[]>;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** SQLite and GroveIndex also create files of their own throughout the process's life. */
export function privateWrites() {
  process.umask(0o077);
}

/** At feeder startup, repair the existing data tree without following links out of it. */
export function repairModes(root: string) {
  try {
    repairTree(realpathSync(root));
  } catch (error) {
    if (code(error) !== "ENOENT") throw error;
  }
}

function repairTree(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info || !(info.isDirectory() || info.isFile())) return;
  const mode = info.isDirectory() ? 0o700 : 0o600;
  try {
    if (info.mode & 0o777 & ~mode) chmodSync(path, mode);
    if (info.isDirectory()) for (const name of readdirSync(path)) repairTree(join(path, name));
  } catch (error) {
    // Another writer can finish a draft or remove a SQLite journal during the walk.
    if (code(error) !== "ENOENT") throw error;
  }
}

export class LocalFolder implements Storage {
  readonly #root: string;

  constructor(root: string) {
    // A worker shares the parent’s mask and cannot set it itself.
    if (isMainThread) privateWrites();
    else if ((process.umask() & 0o077) !== 0o077)
      throw new Error("Set private writes before starting a record worker.");
    this.#root = root;
  }

  async create(path: string, text: string) {
    return (await this.#draft(path, text)).create();
  }

  async replace(path: string, text: string) {
    await this.#change(path, async () => (await this.#draft(path, text)).replace());
  }

  async append(path: string, text: string) {
    const target = join(this.#root, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await appendFile(target, text, { mode: 0o600 });
  }

  remove(path: string) {
    return this.#change(path, () => rm(join(this.#root, path), { force: true }));
  }

  // Only replacement and removal can invalidate files in a snapshot. Keep an
  // empty notice across the operation, including when several writers overlap.
  async #change(path: string, write: () => Promise<void>) {
    if (!path.startsWith("items/")) return write();
    const dir = join(this.#root, "changing");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (;;) {
      const notice = join(dir, randomUUID());
      using lock = new DatabaseSync(notice, { timeout: 1000 });
      // No data to recover and no journal to leave behind on a crash.
      lock.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
      // A search can reclaim the empty file between open and lock. It holds
      // its read lock through unlink, so once we own the lock we can tell.
      if (!lstatSync(notice, { throwIfNoEntry: false })) continue;
      try {
        return await write();
      } finally {
        await rm(notice, { force: true });
      }
    }
  }

  // A writer can be invisible in this PID namespace. Only reclaim a notice
  // while holding a lock incompatible with the writer's exclusive lock.
  changes() {
    const dir = join(this.#root, "changing");
    let stat = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!stat) return "";
    if (!stat.isDirectory()) return;
    const notices = readdirSync(dir);
    if (notices.length) {
      for (const name of notices) {
        if (!/^[0-9a-f-]{36}$/.test(name)) return;
        const notice = join(dir, name);
        try {
          using lock = new DatabaseSync(notice, { readOnly: true });
          lock.exec("BEGIN; SELECT count(*) FROM sqlite_schema");
          unlinkSync(notice);
        } catch {
          return;
        }
      }
      stat = lstatSync(dir, { bigint: true });
      if (readdirSync(dir).length) return;
    }
    return stat.dev + ":" + stat.ino + ":" + stat.ctimeNs;
  }

  async #draft(path: string, text: string) {
    const target = join(this.#root, path);
    const drafts = join(this.#root, "tmp");
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await mkdir(drafts, { recursive: true, mode: 0o700 });
    return draftOf(target, text, { drafts });
  }

  /** Calls `changed` after files were created or replaced here, by any process. Gives what ends it. */
  watch(changed: () => void, failed: (error: Error) => void): () => void {
    // Every draft goes from here once its file has its name.
    const drafts = join(this.#root, "tmp");
    mkdirSync(drafts, { recursive: true, mode: 0o700 });
    const watcher = watch(drafts, changed).on("error", failed);
    return () => watcher.close();
  }

  #days() {
    return readdirSync(join(this.#root, "items"), { withFileTypes: true })
      .filter((day) => day.isDirectory() && /^\d{4}-\d\d-\d\d$/.test(day.name))
      .map((day) => day.name)
      .sort();
  }

  // Between verification and use in this call, catch further publications.
  // LocalFolder links, renames or unlinks a file for every record change.
  directories() {
    const root = join(this.#root, "items");
    return this.#days()
      .map((day) => {
        const dir = lstatSync(join(root, day), { bigint: true });
        return day + ":" + dir.dev + ":" + dir.ino + ":" + dir.ctimeNs;
      })
      .join("\n");
  }

  // Same order as MemoryRecord.items. Ignore stray paths as the record does.
  *itemPaths() {
    const root = this.#root;
    for (const day of this.#days()) {
      const path = `items/${day}`;
      for (const name of readdirSync(join(root, path)).sort()) {
        if (!name.endsWith(".md")) continue;
        yield `${path}/${name}`;
      }
    }
  }

  pastStamps() {
    const directories = this.directories();
    const stamps = [];
    for (const path of this.itemPaths()) {
      // Neither stamp delimiter is allowed in an item id.
      if (path.includes(":") || path.includes("\n")) continue;
      const stamp = this.stamp(path);
      if (!stamp) return;
      stamps.push(stamp);
    }
    return { directories, stamps: stamps.join("") };
  }

  stamp(path: string) {
    const file = lstatSync(`${this.#root}/${path}`, { throwIfNoEntry: false });
    if (file?.isFile()) return `${path}:${file.dev}:${file.ino}:${file.size}:${file.ctimeMs}\n`;
    return undefined;
  }

  async read(path: string) {
    try {
      return await readFile(join(this.#root, path), "utf8");
    } catch (error) {
      if (code(error) === "ENOENT") return undefined;
      throw error;
    }
  }

  async list(folder: string) {
    try {
      const options = { recursive: true, withFileTypes: true } as const;
      const found = await readdir(join(this.#root, folder), options);
      return found
        .filter((entry) => entry.isFile())
        .map((entry) => relative(this.#root, join(entry.parentPath, entry.name)))
        .sort();
    } catch (error) {
      if (code(error) === "ENOENT") return [];
      throw error;
    }
  }
}

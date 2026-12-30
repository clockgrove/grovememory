/**
 * Files in an R2 bucket, for the one Durable Object that writes them.
 *
 * R2 lists a thousand files at a time and reads them one by one, which is slow for a whole record. So
 * the object's own database has a copy of every file in a folder that was listed. The bucket is what
 * counts: each start lists it, and drops from the copy what is not the same there. The copy can be
 * deleted at any time.
 */
import type { R2Bucket, SqlStorage } from "@cloudflare/workers-types";
import type { Storage } from "./storage.ts";
import { forEach } from "./workers.ts";

/** How many requests a Worker may have waiting at once. More would only queue. */
const AT_ONCE = 6;

/** The etag of every file whose key begins with `prefix` and sorts after `after`. */
export async function etagsIn(bucket: R2Bucket, prefix: string, after?: string) {
  const etags = new Map<string, string>();
  let cursor: string | undefined;
  do {
    const from = cursor ? { cursor } : after !== undefined && { startAfter: after };
    const page = await bucket.list({ prefix, ...from });
    for (const { key, etag } of page.objects) etags.set(key, etag);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return etags;
}

export class Bucket implements Storage {
  readonly #bucket: R2Bucket;
  readonly #prefix: string;
  readonly #copy: SqlStorage;
  /** The paths in each folder that was listed. Nobody else writes, so each is listed once. */
  readonly #folders = new Map<string, Promise<Set<string>>>();

  /** `prefix` is what every path begins with in the bucket, such as `record/`. */
  constructor(bucket: R2Bucket, prefix: string, copy: SqlStorage) {
    this.#bucket = bucket;
    this.#prefix = prefix;
    this.#copy = copy;
    copy.exec(
      "CREATE TABLE IF NOT EXISTS copy (path TEXT PRIMARY KEY, etag TEXT NOT NULL, text TEXT NOT NULL)",
    );
  }

  async create(path: string, text: string) {
    // R2 looks for the file as it puts this one in place, and gives null when there is one.
    const onlyIf = new Headers({ "If-None-Match": "*" });
    const made = await this.#bucket.put(this.#prefix + path, text, { onlyIf });
    await this.#wrote(path, text, made?.etag);
    return made !== null;
  }

  async replace(path: string, text: string) {
    const made = await this.#bucket.put(this.#prefix + path, text);
    await this.#wrote(path, text, made?.etag);
  }

  async remove(path: string) {
    await this.#bucket.delete(this.#prefix + path);
    this.#copy.exec("DELETE FROM copy WHERE path = ?", path);
    for (const [folder, paths] of this.#folders)
      if (path.startsWith(`${folder}/`)) (await paths).delete(path);
  }

  /** R2 cannot add to a file. This makes one beside it, `<path>-<time>`, at the first free time. */
  async append(path: string, text: string) {
    const [, stem, ending] = /^(.*?)(\.[^./]*)?$/s.exec(path) ?? [];
    let time = Date.now();
    while (!(await this.create(`${stem}-${time}${ending ?? ""}`, text))) time++;
  }

  async read(path: string) {
    const folder = [...this.#folders].find(([name]) => path.startsWith(`${name}/`));
    if (folder) {
      await folder[1];
      const [row] = this.#copy.exec<{ text: string }>("SELECT text FROM copy WHERE path = ?", path);
      if (row) return row.text;
    }
    return (await this.#read(path))?.text;
  }

  async list(folder: string) {
    let paths = this.#folders.get(folder);
    if (!paths) {
      paths = this.#load(folder);
      this.#folders.set(folder, paths);
      paths.catch(() => this.#folders.delete(folder)); // the next one tries again
    }
    return [...(await paths)].sort();
  }

  async #read(path: string) {
    const found = await this.#bucket.get(this.#prefix + path);
    return found ? { text: await found.text(), etag: found.etag } : undefined;
  }

  /** `etag` is undefined when the file was there already, with a text that is not known here. */
  async #wrote(path: string, text: string, etag: string | undefined) {
    for (const [folder, paths] of this.#folders) {
      if (!path.startsWith(`${folder}/`)) continue;
      (await paths).add(path);
      if (etag !== undefined) this.#keep(path, etag, text);
    }
  }

  #keep(path: string, etag: string, text: string) {
    try {
      this.#copy.exec("INSERT OR REPLACE INTO copy VALUES (?, ?, ?)", path, etag, text);
    } catch {
      // Too long for a row, so it is read from the bucket each time.
      this.#copy.exec("DELETE FROM copy WHERE path = ?", path);
    }
  }

  async #load(folder: string): Promise<Set<string>> {
    const found = await etagsIn(this.#bucket, `${this.#prefix}${folder}/`);
    const etags = new Map([...found].map(([key, etag]) => [key.slice(this.#prefix.length), etag]));

    const rows = this.#copy.exec<{ path: string; etag: string }>(
      "SELECT path, etag FROM copy WHERE path GLOB ?",
      `${folder}/*`,
    );
    const missing = new Set(etags.keys());
    for (const { path, etag } of rows.toArray())
      if (etags.get(path) === etag) missing.delete(path);
      else this.#copy.exec("DELETE FROM copy WHERE path = ?", path);

    // Each is kept as it is read, so a start that is cut off leaves less to the next one.
    await forEach(missing, AT_ONCE, async (path) => {
      // A failed preload of an item can be retried and reported by the record's own read.
      const found =
        folder === "items" ? await this.#read(path).catch(() => undefined) : await this.#read(path);
      if (found) this.#keep(path, found.etag, found.text);
    });
    return new Set(etags.keys());
  }
}

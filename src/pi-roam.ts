import { copyFile, lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hash } from "./history-info.ts";

export function piRoot() {
  return process.platform === "darwin"
    ? join(homedir(), "Library/Application Support/Pi/pis")
    : join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "pi/pis");
}

const workspaces = "pi.things.store:pi.things.workspaces";
const owners = "pi.things.store:pi.things.owner";
const agents = "pi.sessions.store:pi.sessions.agents";
const conversations = "pi.sessions.store:pi.sessions.conversations";
export const entries = "pi.harness.durable:entries";

async function fileStamp(path: string, optional = false) {
  const info = await lstat(path, { bigint: true }).catch((error) => {
    if (optional && error.code === "ENOENT") return;
    throw error;
  });
  if (!info) return;
  if (!info.isFile()) throw new Error("Not a file");
  return {
    stamp: [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join("/"),
    modified: Number(info.mtimeNs) / 1e6,
    size: Number(info.size),
  };
}
async function stamp(path: string) {
  const [db, wal, journal] = await Promise.all([
    fileStamp(path),
    fileStamp(path + "-wal", true),
    fileStamp(path + "-journal", true),
  ]);
  if (!db || journal) throw new Error("Busy store");
  return {
    stamp: db.stamp + "/" + (wal?.stamp ?? ""),
    wal,
    modified: Math.max(db.modified, wal?.modified ?? 0),
    size: db.size + (wal?.size ?? 0),
  };
}

// Even a read-only SQLite connection can create -shm and update locks in it.
// Let SQLite recover committed WAL frames only in a private, stable copy.
export async function snapshot<T>(
  path: string,
  expected: string,
  tables: string[],
  read: (db: DatabaseSync) => Promise<T>,
) {
  const dir = await mkdtemp(join(tmpdir(), "grovememory-pi-"));
  try {
    const file = join(dir, "store.sqlite");
    const before = await stamp(path);
    if (before.stamp !== expected) throw new Error("Changed store");
    await copyFile(path, file);
    if (before.wal) await copyFile(path + "-wal", file + "-wal");
    if ((await stamp(path)).stamp !== expected) throw new Error("Busy store");
    using db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    if (db.prepare("SELECT version FROM chord_store_schema WHERE singleton=1").get()?.version !== 4)
      throw new Error("Unknown store");
    const definition = db.prepare("SELECT definition FROM chord_tables WHERE name=?");
    for (const table of tables) {
      const form = JSON.parse(String(definition.get(table)?.definition));
      if (form.version !== 1 || form.state !== "ready") throw new Error("Unknown table");
    }
    // The read transaction holds the open files. Unlink them before a reader can
    // spend time waiting on the redactor or be stopped mid-import.
    if (process.platform !== "win32") await rm(dir, { recursive: true, force: true });
    return await read(db);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface PiConversation {
  session: string;
  title: string;
  folder: string;
  helper: string;
  parent: string;
  activity: number;
}
export interface PiSession {
  owner: string;
  threads: Map<string, PiConversation>;
}
function folder(value: unknown): string {
  const location = JSON.parse(String(value));
  if (location === null) return "";
  if (typeof location.folder !== "string") throw new Error("Unknown location");
  return location.folder;
}

async function sessions(path: string, version: string, pi: string) {
  return snapshot(path, version, [owners, workspaces, agents, conversations], async (db) => {
    const people = db.prepare(`SELECT person FROM "${owners}"`).all();
    const owner = people[0]?.person;
    if (people.length !== 1 || typeof owner !== "string" || !owner)
      throw new Error("Unknown owner");
    const found = new Map<string, PiSession>();
    const rows = db.prepare(`SELECT w.workspace,w.name AS title,a.main,a.location AS base,
 c.conversation,c.name,c.location,c.lastActivityAt,c.subagent,c.forked
 FROM "${workspaces}" w JOIN "${agents}" a ON w.workspace=a.session
 LEFT JOIN "${conversations}" c ON c.agentThing=a.agentThing
 WHERE w.kind='pi.sessions.session'`);
    for (const row of rows.iterate()) {
      const id = String(row.workspace);
      let one = found.get(id);
      if (!one) found.set(id, (one = { owner, threads: new Map() }));
      const key = String(row.conversation ?? row.main);
      const session = (thread: string) => id + "-" + hash(pi).slice(0, 12) + "-" + thread;
      const parent = row.subagent || row.forked ? session(String(row.main)) : "";
      one.threads.set(key, {
        session: session(key),
        title: String(row.title),
        folder: folder(row.location) || folder(row.base),
        activity: Number(row.lastActivityAt ?? 0),
        parent,
        helper: parent ? (row.forked ? "copy of " + parent + " · " : "") + (row.name || key) : "",
      });
    }
    return found;
  });
}

export type PiJob = { info: PiSession; version: string };

export class PiIndex {
  readonly #servers = new Map<string, { version: string; data: Map<string, PiSession> }>();
  async scan(root: string, report: () => void) {
    const found = [];
    const pis = await readdir(root, { withFileTypes: true }).catch((error) => {
      if (error.code !== "ENOENT") report();
      return [];
    });
    for (const pi of pis) {
      if (!pi.isDirectory() || /^\..+\.secrets-key-.+$/.test(pi.name)) continue;
      const home = join(root, pi.name);
      const server = join(home, "server/store.sqlite");
      try {
        const version = (await stamp(server)).stamp;
        let saved = this.#servers.get(server);
        if (saved?.version !== version) {
          saved = { version, data: await sessions(server, version, pi.name) };
          this.#servers.set(server, saved);
        }
        const workers = join(home, "workers");
        const dirs = await readdir(workers, { withFileTypes: true });
        const missing = new Set(saved.data.keys());
        for (const dir of dirs) {
          if (!dir.isDirectory()) continue;
          const info = saved.data.get(dir.name);
          if (!info) continue;
          missing.delete(dir.name);
          const path = join(workers, dir.name, "store.sqlite");
          try {
            const file = await stamp(path);
            // Activity changes on every turn. Only a metadata change needs old text again.
            const metadata = hash(
              JSON.stringify([
                info.owner,
                ...Array.from(info.threads.values(), (thread) => ({
                  ...thread,
                  activity: undefined,
                })),
              ]),
            );
            found.push({
              path,
              key: hash(path),
              size: file.size,
              modified: file.modified,
              stamp: file.stamp + "/" + metadata,
              pi: { info, version: file.stamp },
              kind: "pi-roam" as const,
            });
          } catch {
            report();
          }
        }
        if (missing.size) report();
      } catch {
        report();
      }
    }
    return found;
  }
}
export const piWarning = "A Pi Roam database is missing, busy or unrecognized. Will try again.";

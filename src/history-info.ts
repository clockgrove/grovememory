import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const historyFolder = (record: string) => resolve(record) + ".sessions";
export const historyFile = (record: string) => join(historyFolder(record), "history.sqlite");
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export const serviceFile = (record: string) => join(historyFolder(record), "history.service");

/** Only the history worker takes this exclusive lock. SQLite releases it even on a crash. */
export function historyRunning(record: string) {
  try {
    using probe = new DatabaseSync(serviceFile(record), { readOnly: true });
    probe.prepare("PRAGMA schema_version").get();
    return false;
  } catch (error) {
    return (error as { errcode?: number }).errcode === 5; // SQLITE_BUSY
  }
}

/** What the tools and the check of the setup say while the store is being filled. */
export interface Progress {
  /** Logs still to read in the service's first pass, and none after it. */
  left: number;
  logs: number;
  /** Every log that changed at or after this moment has been read. */
  since?: string;
  at: string;
}
export function historyProgress(db: DatabaseSync): Progress | undefined {
  const row = db.prepare("SELECT value FROM meta WHERE name='progress'").get();
  return row ? JSON.parse(String(row.value)) : undefined;
}

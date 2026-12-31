import { DatabaseSync } from "node:sqlite";
import type { LocalFolder } from "./storage.ts";

interface Copy {
  data: string;
  stamps: string;
  sum: string;
}
interface Batch {
  copy: Copy;
  last: string;
  producer: number;
  form: number;
}
export interface PastScan {
  record: string;
  result: Promise<ReturnType<LocalFolder["pastStamps"]>>;
  save(batch: Batch): void;
}

export function appendPast(db: DatabaseSync, copy: Copy) {
  db.prepare("INSERT INTO past VALUES (?,?,?)").run(copy.data, copy.stamps, copy.sum);
}

export function extendPast(file: string, { copy, last, producer, form }: Batch) {
  using db = new DatabaseSync(file);
  db.exec("PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
  // Erase and redo discard the batches before changing the record.
  if (
    db.prepare("PRAGMA user_version").get()?.user_version !== form ||
    db.prepare("PRAGMA application_id").get()?.application_id !== producer ||
    db.prepare("SELECT digest FROM past ORDER BY rowid DESC LIMIT 1").get()?.digest !== last
  )
    return;
  appendPast(db, copy);
  db.exec("COMMIT");
}

import type { Item } from "../../src/items.ts";
import { MemoryRecord } from "../../src/record.ts";
import type { Redactor } from "../../src/redact.ts";
import type { Storage } from "../../src/storage.ts";
import { testRedactor } from "./redactor.ts";

/** A record that lives in memory. */
export const recordOf = (...items: Item[]) => recordWith(testRedactor(), ...items);

export async function recordWith(redactor: Redactor, ...items: Item[]) {
  const files = new Map<string, string>();
  const storage: Storage = {
    create: async (path, text) => !files.has(path) && Boolean(files.set(path, text)),
    replace: async (path, text) => void files.set(path, text),
    append: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
    remove: async (path) => void files.delete(path),
    read: async (path) => files.get(path),
    list: async (folder) => [...files.keys()].filter((path) => path.startsWith(folder)).sort(),
  };
  const record = new MemoryRecord(storage, redactor);
  for (const { receivedAt: _, ...item } of items) await record.add(item);
  return record;
}

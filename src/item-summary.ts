/** What the record and the server tell each other of an item, to see whether both hold the same. */
import { createHash } from "node:crypto";
import type { Item, Kind } from "./items.ts";

export interface ItemSummary {
  id: string;
  kind: Kind;
  /** Of all but `receivedAt`, which each record has its own of. */
  hash: string;
  receivedAt: string;
}

const hashes = new WeakMap<Item, string>();

/** Fields count by their name and not by their place. */
const sorted = (_: string, value: unknown) =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

export function summaryOf(item: Item): ItemSummary {
  const { receivedAt, ...rest } = item;
  let hash = hashes.get(item);
  if (hash === undefined) {
    hash = createHash("sha256").update(JSON.stringify(rest, sorted)).digest("base64url");
    hashes.set(item, hash);
  }
  return { id: item.id, kind: item.kind, hash, receivedAt };
}

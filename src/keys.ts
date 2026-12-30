/**
 * The keys that open the server. Each is made with `gidx keys new`, which gives the key and its
 * entry. The entry has only a hash of it, and the server gets the entries, so it holds no key.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** `write` is for the one that sends the items in. A session's is `read`. */
const Entry = z.strictObject({
  tenantId: z.literal("default"),
  keyId: z.string().regex(/^[a-zA-Z0-9-]+$/),
  scope: z.enum(["read", "write"]),
  label: z.string(),
  secretHash: z.string().regex(/^[\da-f]{64}$/),
});
export type Entry = z.infer<typeof Entry>;

/** The entries by id, from the secret's JSON list. Throws on any that is not whole. */
export function entriesIn(secret: string): Map<string, Entry> {
  const entries = z.array(Entry).min(1).parse(JSON.parse(secret));
  const byId = new Map(entries.map((entry) => [entry.keyId, entry]));
  if (byId.size !== entries.length) throw new Error("Two keys have one id.");
  return byId;
}

const parts = (key: string) => /^gidx_default_([^_]+)_(.+)$/i.exec(key);
const hashOf = (secret: string) => createHash("sha256").update(secret).digest();

/** The entry that lets a key in. Throws on what is no key. */
export function entryFor(key: string, scope: Entry["scope"], label: string): Entry {
  const [, keyId, secret = ""] = parts(key) ?? [];
  const secretHash = hashOf(secret).toString("hex");
  return Entry.parse({ tenantId: "default", keyId, scope, label, secretHash });
}

/** The entry of the key in an `Authorization` header. It takes the same time for any wrong secret. */
export function entryOf(
  header: string | null,
  entries: ReadonlyMap<string, Entry>,
): Entry | undefined {
  const [, key = ""] = /^Bearer (.+)$/i.exec(header ?? "") ?? [];
  const [, id = "", secret = ""] = parts(key) ?? [];
  const entry = entries.get(id);
  const hash = hashOf(secret);
  const expected = entry ? Buffer.from(entry.secretHash, "hex") : Buffer.alloc(hash.length);
  return timingSafeEqual(hash, expected) ? entry : undefined;
}

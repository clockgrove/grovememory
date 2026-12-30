/** Private, local copies only. No part of this folder is sent by sync. */
import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";
import { z } from "zod";
import { openRedactor } from "./open.ts";
import { openModels } from "./models.ts";
import { DaySpending } from "./spending.ts";
import { openUsage } from "./open-usage.ts";
import type { Redactor } from "./redact.ts";
import type { Storage } from "./storage.ts";

const Query = z.strictObject({ search: z.uuidv4(), words: z.string(), at: z.iso.datetime() });
const cleared = "searches-cleared";

export async function saveWords(storage: Storage, redactor: Redactor, data: string) {
  const { search, words, at } = Query.parse(JSON.parse(data));
  const path = "searches/" + search;
  // A remote clock can be ahead. Any local clearance during this save wins.
  const generation = await storage.read(cleared);
  if (generation && generation >= at) return;
  const erased = async () => (await storage.read(cleared)) !== generation;
  const [safe] = await redactor.redact([words]);
  if (!safe || (await erased())) return;
  // An erasure could have swept the folder while this file was being made.
  if ((await storage.create(path, safe)) && (await erased())) await storage.remove(path);
}

export async function eraseWords(storage: Storage) {
  await storage.replace(cleared, `${new Date().toISOString()}\n${crypto.randomUUID()}`);
  for (const path of await storage.list("searches")) await storage.remove(path);
}

/** A one-call client closes stdio as soon as it has the answer. Only a pipe carries the text. */
export async function passWords(search: string, words: string, at: string) {
  await new Promise<void>((resolve) => setImmediate(resolve));
  const child = spawn(process.execPath, [import.meta.filename], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ search, words, at }));
  child.unref();
}

if (import.meta.main) {
  try {
    const usage = openUsage("server");
    const settings = process.env.GROVEMEMORY_CONFIG_DIR;
    if (usage && settings) {
      const data = await text(process.stdin);
      const day = DaySpending.forHook(settings);
      const models = await openModels(process.env, fetch, (_, usd) => day.add(usd));
      await saveWords(usage.storage, openRedactor(process.env, models), data);
    }
  } catch {
    // Never log the query or an exception containing it.
  }
}

/** An owner-page request is limited to one page of random search ids. */
export async function requestedWords(storage: Storage, data: string) {
  const { request, ids } = z
    .strictObject({ request: z.uuidv4(), ids: z.array(z.uuidv4()).max(50) })
    .parse(JSON.parse(data));
  const generation = await storage.read(cleared);
  const words = await Promise.all(
    ids.map(async (id) => (await storage.read("searches/" + id))?.slice(0, 500)),
  );
  if (generation !== (await storage.read(cleared))) return;
  return JSON.stringify({ request, words });
}

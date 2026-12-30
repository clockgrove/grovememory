/**
 * Measures the whole system on a history: given the messages up to a moment, is what it lists right?
 *
 * `node evals/measure.ts` measures the invented history of `evals/histories.ts`.
 * `node evals/measure.ts <folder>` measures a private one, with `messages.json` and, when it is known
 * what is to be listed at some moments, `moments.json`. It saves the items under `runs/`.
 * `node evals/measure.ts <folder> --items <file>` scores the items of an earlier run again, with the
 * view as it is now, and asks no model. It prints numbers only.
 *
 * The messages are read in memory, by the steps of `src/dream.ts`.
 */
import { writeWhole } from "../src/whole-file.ts";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { dream, type Report, stepsOf } from "../src/dream.ts";
import { inventedHistory, type Moment, type Told } from "./histories.ts";
import type { Copy, Item } from "../src/items.ts";
import { Meter } from "../src/meter.ts";
import { type Models, openModels } from "../src/models.ts";
import { MemoryRecord } from "../src/record.ts";
import { Redactor } from "../src/redact.ts";
import { type MemorySearch, openSearch } from "../src/search.ts";
import type { Storage } from "../src/storage.ts";
import { isListed, type Standing, standings } from "../src/view.ts";

/** A record that lives in memory, so nothing of a private history is written anywhere. */
export function memoryRecord() {
  const files = new Map<string, string>();
  const storage: Storage = {
    create: async (path, text) => !files.has(path) && Boolean(files.set(path, text)),
    replace: async (path, text) => void files.set(path, text),
    append: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
    remove: async (path) => void files.delete(path),
    read: async (path) => files.get(path),
    list: async (folder) => [...files.keys()].filter((path) => path.startsWith(folder)).sort(),
  };
  // The history is redacted already.
  const names = { find: async () => [], filter: async () => [] };
  const settings = { key: Buffer.alloc(32, 1), keep: [], remove: [], names };
  return new MemoryRecord(storage, new Redactor(async () => settings));
}

/** Reads the history as `src/dream.ts` reads the logs into a record, as if on its last day. */
export async function measure(
  messages: readonly Told[],
  models: Models,
  search: MemorySearch,
  spent = new Meter(),
  copies: readonly Omit<Copy, "receivedAt">[] = [],
): Promise<{ items: Item[]; report: Report }> {
  const record = memoryRecord();
  for (const copy of copies) await record.add(copy);
  for (const { context, ...message } of messages) {
    await record.add({ ...message, kind: "message" });
    // A message that is only shown counts as read, with nothing in it.
    const read = {
      kind: "reading" as const,
      message: message.id,
      decisions: [],
      by: "none",
      text: "",
    };
    if (context) await record.add({ id: `${message.id}-r`, saidAt: message.saidAt, ...read });
  }
  const last =
    messages
      .map(({ saidAt }) => saidAt)
      .sort()
      .at(-1) ?? new Date().toISOString();
  const now = new Date(Date.parse(last) + 24 * 60 * 60 * 1000).toISOString();
  const steps = stepsOf({
    record,
    search,
    models: spent.counted(models),
    messages: [],
    repositories: new Map(),
    now,
  });
  const { report, ...ended } = await dream(steps, record, spent);
  if ("error" in ended) throw ended.error;
  return { items: await record.items(), report };
}

/** The same, with the models and an index that the settings name. The index is kept only meanwhile. */
export async function measureNow(
  messages: readonly Told[],
  copies: readonly Omit<Copy, "receivedAt">[] = [],
): Promise<{ items: Item[]; report: Report }> {
  const meter = new Meter();
  const models = await openModels(process.env, fetch, meter.spent);
  const dir = await mkdtemp(join(tmpdir(), "measure-"));
  try {
    const index = await openSearch({ GROVEMEMORY_INDEX_DIR: dir });
    return await measure(messages, models, index, meter, copies).finally(() => index.close());
  } finally {
    await rm(dir, { recursive: true });
  }
}

export type Share = [count: number, of: number];

/**
 * The messages with a decision that is listed at a time. One that was said again or narrowed is there
 * in what stands for it.
 */
export function listedAt(items: readonly Item[], at: string): Set<string> {
  const all = standings(items, { at });
  const standsIn = (one: Standing): Standing => {
    const next = one.by && all.get(one.by.id);
    return next && (one.state === "again" || one.how === "narrows") ? standsIn(next) : one;
  };
  const listed = [...all.values()].filter((one) => isListed(standsIn(one)));
  return new Set(listed.map(({ decision }) => decision.message));
}

/**
 * At every moment: how many of the messages whose decisions hold are not listed, and how many of
 * those that are over still are.
 */
export function score(items: readonly Item[], moments: readonly Moment[]) {
  const missing: Share = [0, 0];
  const outdated: Share = [0, 0];
  for (const { at, holds, gone } of moments) {
    const listed = listedAt(items, at);
    missing[0] += holds.filter((id) => !listed.has(id)).length;
    missing[1] += holds.length;
    outdated[0] += gone.filter((id) => listed.has(id)).length;
    outdated[1] += gone.length;
  }
  return { missing, outdated };
}

/**
 * The range a rate most likely lies in when `k` of `n` were seen: Wilson's interval at 95%. With few
 * cases it is wide, and that is the point of printing it.
 */
export function interval(k: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const middle = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  const scale = 1 + (z * z) / n;
  return [Math.max(0, (middle - spread) / scale), Math.min(1, (middle + spread) / scale)];
}

/** `3 of 40 (8%, 3% to 20%)`. */
export function rate([k, n]: Share): string {
  if (!n) return "0 of 0";
  const [low, high] = interval(k, n).map((x) => Math.round(x * 100));
  return `${k} of ${n} (${Math.round((k / n) * 100)}%, ${low}% to ${high}%)`;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { items: { type: "string" } },
  });
  const [folder] = positionals;
  const json = async (name: string) => JSON.parse(await readFile(join(folder ?? "", name), "utf8"));
  const { messages, moments }: { messages: Told[]; moments: Moment[] } = folder
    ? {
        messages: await json("messages.json"),
        moments: await json("moments.json").catch(() => []),
      }
    : inventedHistory();

  let items: Item[];
  if (values.items) [{ items }] = JSON.parse(await readFile(values.items, "utf8"));
  else {
    const measured = await measureNow(messages);
    items = measured.items;
    console.log(JSON.stringify(measured.report, null, 1));
    if (folder) {
      await mkdir(join(folder, "runs"), { recursive: true, mode: 0o700 });
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-items.json`;
      await writeWhole(join(folder, "runs", name), JSON.stringify([{ items }]));
    }
  }
  const { missing, outdated } = score(items, moments);
  console.log(`Listed now: ${[...standings(items).values()].filter(isListed).length}`);
  console.log(`At the moments: missing ${rate(missing)}; outdated but listed ${rate(outdated)}`);
}

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openFeed, type Options } from "../../src/feed-run.ts";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { scripted, search } from "./models.ts";
import { testRedactor } from "./redactor.ts";

export async function feedRun(t: TestContext, options: Partial<Options> = {}) {
  const root = await mkdtemp(join(tmpdir(), "feed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = join(root, "a.jsonl");
  await writeFile(log, "");
  const record = new MemoryRecord(new LocalFolder(join(root, "record")), testRedactor());
  const run = await openFeed(
    {
      folders: [root],
      settings: join(root, "settings"),
      openRecord: () => record,
      openModels: async () => scripted({ writes: {} }).models,
      openSearch: async () => search,
      nowCalled: async () => undefined,
      ...options,
    },
    new AbortController().signal,
  );
  return { run, log, record };
}

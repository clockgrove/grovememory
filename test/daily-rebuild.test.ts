import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeDays } from "../src/daily.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { Sync } from "../src/sync.ts";
import { Usage } from "../src/usage.ts";
import { day } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("rebuilding all days rewrites and sends only a changed day", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "days-"));
  t.after(() => rm(root, { recursive: true }));
  const folder = new LocalFolder(root);
  const usage = new Usage(folder, "feeder");
  await usage.add({ kind: "health", at: day(1) }, { kind: "health", at: day(2) });
  const summaries = await writeDays(usage, [], "UTC");
  const paths = await folder.list("daily");
  assert.deepEqual(paths, ["daily/2031-04-01.json", "daily/2031-04-02.json"]);
  const there: Record<string, string> = {};
  for (const summary of summaries) {
    summary.madeAt = day(3);
    const path = "daily/" + summary.day + ".json";
    const text = JSON.stringify(summary, null, 2) + "\n";
    await folder.replace(path, text);
    await utimes(join(root, path), 1, 1);
    there[path] = createHash("md5").update(text).digest("hex");
  }
  const sent: string[] = [];
  const sync = new Sync();
  const run = async () =>
    sync.run({
      settings: root,
      usage: folder,
      record: new MemoryRecord(new LocalFolder(join(root, "record")), testRedactor()),
      now: new Date(day(3)),
      receive: true,
      all: true,
      stop: new AbortController().signal,
      isAsked: () => false,
      fail: async (error) => {
        throw error;
      },
      note: async () => {
        await writeDays(usage, [], "UTC");
      },
      ask: async (path) => {
        if (path === "/v1/files") return Response.json(there);
        if (path === "/v1/items") return Response.json([]);
        if (path.startsWith("/v1/files/daily/")) sent.push(path);
        return new Response();
      },
    });
  await run();
  assert.deepEqual(sent, []);
  for (const path of paths) assert.equal((await stat(join(root, path))).mtimeMs, 1000);
  assert.deepEqual(await writeDays(usage, [], "UTC"), summaries);
  await usage.add({ kind: "health", at: "2031-04-02T10:00:00.000Z" });
  await run();
  assert.deepEqual(sent, ["/v1/files/daily/2031-04-02.json"]);
  assert.equal((await stat(join(root, "daily/2031-04-01.json"))).mtimeMs, 1000);
});

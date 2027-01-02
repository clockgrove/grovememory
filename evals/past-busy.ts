/** Run with a clean home (no optional reranker). Keep writes on their own clock during sync scans. */
import { forEach } from "../src/workers.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "../test/helpers/items.ts";
import { testRedactor } from "../test/helpers/redactor.ts";

const interval = 2000;
const memory = (record: string) => new MemoryRecord(new LocalFolder(record), testRedactor());
if (parentPort) {
  const writer = memory(workerData);
  const first = Date.now() + interval;
  parentPort.postMessage(first);
  for (let i = 0; ; i++) {
    await wait(first + i * interval - Date.now());
    assert.ok(
      await writer.add({
        kind: "extract",
        id: "extract-" + i,
        session: "kiln",
        saidAt: day(2),
        until: day(2),
        messages: ["pot-0"],
        decisions: [],
        text: "Checked the glaze.",
      }),
    );
    parentPort.postMessage(i);
  }
} else {
  const root = await mkdtemp(join(tmpdir(), "past-busy-"));
  try {
    const settings = join(root, "settings"),
      logs = join(root, "projects"),
      record = join(root, "record");
    for (const path of [settings, join(logs, "pots"), record])
      await mkdir(path, { recursive: true });
    await connect(settings, "kiln", true);
    await writeFile(
      join(logs, "pots/kiln.jsonl"),
      JSON.stringify({
        uuid: "u1",
        timestamp: day(1),
        sessionId: "kiln",
        origin: { kind: "human" },
        type: "user",
        message: { content: "blue glaze" },
      }) + "\n",
    );
    await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" } });
    const initial = memory(record);
    await forEach(Array(10000).keys(), 16, async (i) => {
      assert.ok(
        await initial.add({
          id: "pot-" + i,
          kind: "message",
          session: "kiln",
          saidAt: day(1),
          text: "Use glaze " + i,
        }),
      );
    });
    await new Ready(record).make(initial);
    const obsolete = process.argv.includes("--obsolete");
    if (obsolete) {
      using db = new DatabaseSync(join(record, "holding.db"));
      assert.ok(db.prepare("SELECT 1 FROM past").get());
      db.exec("PRAGMA application_id = 0");
    }
    const worker = new Worker(import.meta.filename, { workerData: record });
    try {
      const [first] = await once(worker, "message");
      let writes = 0;
      worker.on("message", () => writes++);
      const times = [];
      const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings };
      for (let i = 0; i < 20; i++) {
        // Start just ahead of a publication, including on machines with fast storage.
        const lead = obsolete ? 150 : 27;
        const next = Math.max(0, Math.ceil((Date.now() + lead - first) / interval));
        await wait(first + next * interval - lead - Date.now());
        const start = performance.now();
        const result = await past("past_find", { query: "blue" }, env, "kiln");
        times.push(Math.round(performance.now() - start));
        assert.match(result.content[0]!.text, /blue glaze/);
      }
      const sorted = times.toSorted((a, b) => a - b);
      console.log({
        obsolete,
        writes,
        times,
        medianMs: (sorted[9]! + sorted[10]!) / 2,
        slowestMs: sorted.at(-1),
      });
    } finally {
      await worker.terminate();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

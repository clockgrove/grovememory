/** Measure a lookup with pending messages in a large history, without a model. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { Worker, parentPort, workerData } from "node:worker_threads";

// node evals/past-history.ts 3000 40 runs grep while a separate
// connection commits a one-row update every 40 ms.
if (parentPort) {
  const db = new DatabaseSync(workerData.file, { timeout: 10000 });
  const update = db.prepare("INSERT OR REPLACE INTO meta VALUES('tick', ?)");
  let n = 0;
  update.run(++n);
  const timer = setInterval(() => update.run(++n), workerData.interval);
  parentPort.once("message", () => {
    clearInterval(timer);
    db.close();
    parentPort!.postMessage(n);
  });
  parentPort.postMessage("ready");
} else await measure();

async function measure() {
  // Import the history reader only on the main thread. It listens on parentPort.
  const { historyFile, scanHistory } = await import("../src/history-store.ts");
  const { past } = await import("../src/past.ts");
  const root = await mkdtemp(join(tmpdir(), "past-history-"));
  try {
    const record = join(root, "record");
    const settings = join(root, "settings");
    const logs = join(root, "projects");
    const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings };
    await mkdir(settings);
    await mkdir(join(logs, "pots"), { recursive: true });
    await writeFile(join(settings, "feeder.json"), JSON.stringify({ since: "all" }));
    const rows = Array.from({ length: Number(process.argv[2] ?? 20000) }, (_, i) => {
      const typed = i % 10 === 0;
      const text = (i % 101 === 0 ? "porcelain " : "") + "glaze " + i + " " + "kiln ".repeat(195);
      return JSON.stringify({
        uuid: "u" + i,
        timestamp: new Date(Date.UTC(2031, 0, 1, 0, i)).toISOString(),
        sessionId: "kiln",
        origin: { kind: "human" },
        type: typed ? "user" : "assistant",
        message: { content: typed ? text : [{ type: "text", text }] },
      });
    });
    await writeFile(join(logs, "pots/kiln.jsonl"), rows.join("\n") + "\n");
    await scanHistory({ record, settings, roots: [logs], projects: {} });
    if (process.argv[3]) {
      const worker = new Worker(import.meta.filename, {
        workerData: { file: historyFile(record), interval: Number(process.argv[3]) },
      });
      await once(worker, "message");
      try {
        const times = [];
        for (let i = 0; i < 5; i++) {
          const start = performance.now();
          const answer = await past("past_grep", { pattern: "glaze 29" }, env, "fern");
          times.push(Math.round((performance.now() - start) * 10) / 10);
          console.log("past_grep ms", times[i]);
          assert.equal(answer.isError, false, answer.content[0]!.text);
          assert.match(answer.content[0]!.text, /glaze 29/);
        }
        console.log("median ms", times.toSorted((a, b) => a - b)[2]);
      } finally {
        worker.postMessage("stop");
        const [commits] = await once(worker, "message");
        console.log("writer commits", commits);
      }
      return;
    }
    for (const [name, input] of [
      ["past_typed", {}],
      ["past_find", { query: "porcelain" }],
      ["past_find", { query: "glaze" }],
    ] as const) {
      for (const session of ["kiln", "fern"]) {
        const times = [];
        for (let i = 0; i < 5; i++) {
          const start = performance.now();
          const result = await past(name, input, env, session);
          times.push(Math.round((performance.now() - start) * 10) / 10);
          assert.equal(result.isError, false, result.content[0]!.text);
          if (name === "past_find" || session === "kiln")
            assert.match(result.content[0]!.text, /glaze/);
        }
        console.log(name, input, session, times, "median ms", times.toSorted((a, b) => a - b)[2]);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

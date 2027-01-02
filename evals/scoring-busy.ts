/** Profile scheduling alone. Compare dispatch on the history thread with a dedicated thread. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { Worker, parentPort } from "node:worker_threads";
import { connect } from "../src/connect.ts";
import { scoreTexts } from "../src/rerank-client.ts";
import { scoringService } from "../src/rerank-service.ts";
import { day } from "../test/helpers/items.ts";

async function probe(done: Promise<void>) {
  const service = scoringService(
    async () => ({
      async score() {
        return [1];
      },
      async dispose() {},
    }),
    () => true,
    async () => {},
  );
  let running = true;
  done.then(() => {
    running = false;
  });
  const times = [];
  while (running) {
    const due = performance.now() + 5;
    await wait(5);
    assert.deepEqual(
      await scoreTexts("blue", ["glaze"], () => {
        const [client, server] = duplexPair({ allowHalfOpen: true });
        service.accept(server);
        return client;
      }),
      [1],
    );
    times.push(performance.now() - due);
  }
  await service.stop();
  times.sort((a, b) => a - b);
  return {
    samples: times.length,
    median: times[Math.floor(times.length / 2)],
    p99: times[Math.floor(times.length * 0.99)],
    max: times.at(-1),
  };
}
if (parentPort) {
  const result = probe(once(parentPort, "message").then(() => {}));
  parentPort.postMessage("ready");
  parentPort.postMessage(await result);
} else {
  const { scanHistory } = await import("../src/history-store.ts");
  console.log("rest", await probe(wait(500)));
  for (const separate of [false, true, false, true, false, true]) {
    const root = await mkdtemp(join(tmpdir(), "scoring-"));
    try {
      const settings = join(root, "settings"),
        logs = join(root, "logs"),
        record = join(root, "record");
      for (const dir of [join(logs, "pots"), settings, record])
        await mkdir(dir, { recursive: true });
      await connect(settings, "kiln", true);
      await writeFile(
        join(logs, "pots/kiln.jsonl"),
        Array.from(
          { length: 10000 },
          (_, i) =>
            JSON.stringify({
              uuid: "u" + i,
              timestamp: day(1),
              sessionId: "kiln",
              origin: { kind: "human" },
              type: "user",
              message: { content: "blue glaze " + i },
            }) + "\n",
        ).join(""),
      );
      const worker = separate ? new Worker(import.meta.filename) : undefined;
      if (worker) await once(worker, "message");
      const done = Promise.withResolvers<void>();
      const result = worker
        ? once(worker, "message").then(([stats]) => stats)
        : probe(done.promise);
      const start = performance.now();
      try {
        await scanHistory({ roots: [logs], record, settings, projects: { kiln: "pots" } });
      } finally {
        done.resolve();
        worker?.postMessage("done");
      }
      console.log({ separate, fillMs: performance.now() - start, ...(await result) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

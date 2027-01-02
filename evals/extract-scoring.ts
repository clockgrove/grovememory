/** Count new excerpts started during one warm score, with the device time held constant. */
import assert from "node:assert/strict";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { once } from "node:events";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { scoreTexts } from "../src/rerank-client.ts";
import { scoringService, scorePriority } from "../src/rerank-service.ts";
import { batch } from "../test/helpers/extract-batch.ts";

if (parentPort) {
  const port = parentPort;
  let warm = false;
  const service = scoringService(
    async () => ({
      async score() {
        if (warm) {
          port.postMessage("started");
          await wait(350);
        }
        warm = true;
        return [1];
      },
      async dispose() {},
    }),
    () => true,
    async () => {},
    scorePriority(workerData),
  );
  const query = () =>
    scoreTexts("blue", ["glaze"], () => {
      const [client, server] = duplexPair({ allowHalfOpen: true });
      service.accept(server);
      return client;
    });
  assert.deepEqual(await query(), [1]);
  port.postMessage("ready");
  await once(port, "message");
  const start = performance.now();
  assert.deepEqual(await query(), [1]);
  port.postMessage(performance.now() - start);
  await service.stop();
} else {
  for (let i = 0; i < 3; i++) {
    await using root = await mkdtempDisposable(join(tmpdir(), "extract-score-"));
    const priority = scorePriority();
    const child = new Worker(import.meta.filename, { workerData: priority.count });
    await once(child, "message");
    let pending = false,
      overlap = 0;
    const done = Promise.withResolvers<number>();
    await batch(
      root.path,
      async () => {
        child.postMessage("score");
        await once(child, "message");
        pending = true;
        child.once("message", (ms: number) => {
          pending = false;
          done.resolve(ms);
        });
      },
      () => {
        if (pending) overlap++;
      },
      priority.beforeExtract,
    );
    console.log({ overlap, scoreMs: await done.promise });
  }
}

/** Count new excerpts started during one warm score, with the device time held constant. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { setTimeout as wait } from "node:timers/promises";
import { scoreTexts } from "../src/rerank-client.ts";
import { scoringService } from "../src/rerank-service.ts";
import { batch } from "../test/helpers/extract-batch.ts";

if (process.send) {
  let warm = false;
  const service = scoringService(
    async () => ({
      async score() {
        if (warm) {
          process.send!("started");
          await wait(350);
        }
        warm = true;
        return [1];
      },
      async dispose() {},
    }),
    () => true,
    async () => {},
  );
  const query = () =>
    scoreTexts("blue", ["glaze"], () => {
      const [client, server] = duplexPair({ allowHalfOpen: true });
      service.accept(server);
      return client;
    });
  assert.deepEqual(await query(), [1]);
  process.send("ready");
  await once(process, "message");
  const start = performance.now();
  assert.deepEqual(await query(), [1]);
  process.send(performance.now() - start);
  await service.stop();
} else {
  for (let i = 0; i < 3; i++) {
    await using root = await mkdtempDisposable(join(tmpdir(), "extract-score-"));
    const child = fork(import.meta.filename);
    await once(child, "message");
    let pending = false,
      overlap = 0;
    const done = Promise.withResolvers<number>();
    await batch(
      root.path,
      async () => {
        child.send("score");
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
    );
    console.log({ overlap, scoreMs: await done.promise });
  }
}

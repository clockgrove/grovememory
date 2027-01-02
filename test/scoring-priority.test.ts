import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { scoreTexts } from "../src/rerank-client.ts";
import { scoringService, scorePriority } from "../src/rerank-service.ts";
import { batch } from "./helpers/extract-batch.ts";

test("the next excerpt waits for a score arriving during the previous one", async (t) => {
  await using root = await mkdtempDisposable(join(tmpdir(), "priority-"));
  const priority = scorePriority();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const service = scoringService(
    async () => ({
      async score() {
        started.resolve();
        await finish.promise;
        return [1];
      },
      async dispose() {},
    }),
    () => true,
    async () => {},
    priority,
  );
  t.after(() => {
    finish.resolve();
    return service.stop();
  });
  let pieces = 0;
  let reply: Promise<number[] | undefined> | undefined;
  let answeredAt = 0;
  await batch(
    root.path,
    async () => {
      reply = scoreTexts("blue", ["glaze"], () => {
        const [client, server] = duplexPair({ allowHalfOpen: true });
        service.accept(server);
        return client;
      }).then((scores) => {
        answeredAt = pieces;
        return scores;
      });
      await started.promise;
    },
    () => {
      pieces++;
    },
    async () => {
      const waiting = priority.beforeExtract();
      if (pieces === 2) {
        // Release inference only once the writer has tried to start the third excerpt.
        finish.resolve();
      }
      await waiting;
      if (pieces === 2) assert.equal(Atomics.load(priority.count, 0), 0);
    },
  );
  assert.deepEqual(await reply, [1]);
  assert.equal(answeredAt, 2);
});

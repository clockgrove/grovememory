import assert from "node:assert/strict";
import test from "node:test";
import { forEach } from "../src/workers.ts";

test("a failed worker closes the stream after the other worker finishes", async () => {
  const events: string[] = [];
  async function* source() {
    try {
      for (let n = 0; n < 5; n++) yield n;
    } finally {
      events.push("closed");
    }
  }
  const started = Promise.withResolvers<void>();
  await assert.rejects(
    forEach(source(), 2, async (n) => {
      events.push(String(n));
      if (n === 0) {
        await started.promise;
        throw new Error("stopped");
      }
      started.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      events.push("finished");
    }),
    /stopped/,
  );
  assert.deepEqual(events, ["0", "1", "finished", "closed"]);
});

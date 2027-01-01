import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { test, type TestContext } from "node:test";
import { scoreTexts } from "../src/rerank-client.ts";
import { scoringService } from "../src/rerank-service.ts";
import { scoringWorker } from "../src/rerank-worker.ts";

async function runtime(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "scorer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, ".grovememory");
  await mkdir(home);
  await writeFile(join(home, "rerank.json"), JSON.stringify({ pool: 30, provider: "coreml" }));
  // Shared with the SDK stand-in: loads, load gate, scores, disposals, fail first load, worker starts.
  const state = new Int32Array(new SharedArrayBuffer(6 * 4));
  const service = scoringService(
    scoringWorker({
      env: { ...process.env, HOME: root },
      execArgv: ["--import", import.meta.resolve("./helpers/rerank-runtime.ts")],
      workerData: state,
    }),
    () => true,
    async () => {},
  );
  t.after(service.stop);
  function score(query: string, signal?: () => void) {
    return scoreTexts(query, ["oak", "ash"], () => {
      const [client, server] = duplexPair({ allowHalfOpen: true });
      service.accept(server);
      client.once("data", (chunk) => {
        if (chunk.toString() === "\n" && signal) queueMicrotask(signal);
      });
      return client;
    });
  }
  function counts() {
    const [loads, , scores, disposals] = state;
    return { loads, scores, disposals };
  }
  return { state, score, counts };
}

test("a blocking model load leaves the listener free to signal a second search", async (t) => {
  const { state, score, counts } = await runtime(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = score("oak");
  await Atomics.waitAsync(state, 0, 0, 5000).value;
  assert.equal(state[0], 1);
  const second = score("ash", () => {
    t.mock.timers.tick(2000);
    Atomics.store(state, 1, 1);
    Atomics.notify(state, 1);
  });
  assert.deepEqual(await Promise.all([first, second]), [
    [1, 0],
    [0, 1],
  ]);
  assert.deepEqual(counts(), { loads: 1, scores: 2, disposals: 0 });
});

test("CPU fallback at load is disposed without scoring and the next search retries", async (t) => {
  const { state, score, counts } = await runtime(t);
  state[1] = 1;
  state[4] = 1;
  assert.equal(await score("oak"), undefined);
  assert.deepEqual(counts(), { loads: 1, scores: 0, disposals: 1 });
  assert.deepEqual(await score("ash"), [0, 1]);
  assert.deepEqual(counts(), { loads: 2, scores: 1, disposals: 1 });
  assert.equal(state[5], 2);
});

test("idle release frees the model and reloads in the same worker", async (t) => {
  const { state, score, counts } = await runtime(t);
  state[1] = 1;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.deepEqual(await score("oak"), [1, 0]);
  t.mock.timers.tick(600_000);
  assert.deepEqual(await score("ash"), [0, 1]);
  assert.deepEqual(counts(), { loads: 2, scores: 2, disposals: 1 });
  assert.equal(state[5], 1);
});

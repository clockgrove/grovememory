import assert from "node:assert/strict";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { scoreTexts } from "../src/rerank-client.ts";
import { scoringService } from "../src/rerank-service.ts";

function connection(service: ReturnType<typeof scoringService>) {
  return () => {
    const [client, server] = duplexPair({ allowHalfOpen: true });
    service.accept(server);
    return client;
  };
}

test("the service shares a lazy scorer and releases it after ten idle minutes", async (t) => {
  let loads = 0;
  let disposals = 0;
  let enabled = false;
  const times: number[] = [];
  const service = scoringService(
    async () => {
      ++loads;
      return {
        async score(query, texts) {
          return texts.map((text) => Number(text === query));
        },
        async dispose() {
          ++disposals;
        },
      };
    },
    () => enabled,
    async (ms) => {
      times.push(ms);
    },
  );
  t.after(service.stop);
  const connect = connection(service);
  assert.equal(await scoreTexts("oak", ["oak"], connect), undefined);
  enabled = true;
  assert.equal(loads, 0);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const score = () => scoreTexts("oak", ["ash", "oak"], connect);
  assert.deepEqual(await score(), [0, 1]);
  t.mock.timers.tick(599999);
  assert.deepEqual(await score(), [0, 1]);
  assert.equal(loads, 1);
  assert.equal(times.length, 2);
  t.mock.timers.tick(599999);
  await Promise.resolve();
  assert.equal(disposals, 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(disposals, 1);
  assert.deepEqual(await score(), [0, 1]);
  assert.equal(loads, 2);
});

test("scoring falls back for no service, a model error, wrong score count or a late answer", async (t) => {
  const score = (query: string) => scoreTexts(query, ["pine"], connect);
  assert.equal(
    await scoreTexts("missing", ["pine"], () => {
      throw new Error("no service");
    }),
    undefined,
  );
  const started = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<number[]>();
  const service = scoringService(
    async () => ({
      async score(query) {
        if (query === "error") throw new Error("card unavailable");
        if (query === "wrong") return [1, 2];
        started.resolve();
        return answer.promise;
      },
      async dispose() {},
    }),
    () => true,
    async () => {},
  );
  t.after(service.stop);
  const connect = connection(service);
  assert.equal(await score("error"), undefined);
  assert.equal(await score("wrong"), undefined);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const late = score("late");
  await started.promise;
  t.mock.timers.tick(1500);
  answer.resolve([1]);
  assert.equal(await late, undefined);
});

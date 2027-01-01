import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createConnection, Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { maxRequest, scoreTexts } from "../../src/rerank-client.ts";
import { scoringService, serveScores } from "../../src/rerank-service.ts";

async function address(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "rank-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "run", "scores");
}

test("a private socket returns scores alone and refuses oversized requests", async (t) => {
  const path = await address(t);
  let calls = 0;
  const service = scoringService(
    async () => ({
      async score(query, texts) {
        calls++;
        return texts.map((text) => Number(text === query));
      },
      async dispose() {},
    }),
    () => true,
    async () => {},
  );
  const stop = await serveScores(path, service);
  t.after(stop);
  assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const socket = createConnection({ path });
  socket.on("error", () => {});
  let reply = "";
  socket.on("data", (data) => {
    reply += data;
  });
  const closed = new Promise<void>((resolve) => socket.once("close", resolve));
  socket.end(JSON.stringify({ query: "q".repeat(maxRequest), texts: ["oak"] }));
  await closed;
  assert.equal(reply, "");
  assert.equal(calls, 0);
  assert.deepEqual(
    await scoreTexts("oak", ["ash", "oak"], () => createConnection({ path })),
    [0, 1],
  );
  assert.equal(calls, 1);
});

test("a cold socket allows the full six seconds and signals before loading finishes", async (t) => {
  const path = await address(t);
  const loading = Promise.withResolvers<void>();
  const service = scoringService(
    async () => {
      await loading.promise;
      return {
        async score() {
          return [1];
        },
        async dispose() {},
      };
    },
    () => true,
    async () => {},
  );
  let timeout: number | undefined;
  const stop = await serveScores(path, {
    ...service,
    accept(socket) {
      if (socket instanceof Socket)
        socket.once("end", () => {
          timeout = socket.timeout;
        });
      service.accept(socket);
    },
  });
  t.after(stop);
  const client = createConnection({ path });
  let signal = "";
  client.once("data", (chunk) => {
    signal = chunk.toString();
    loading.resolve();
  });
  const scores = await scoreTexts("oak", ["oak"], () => client).finally(loading.resolve);
  assert.equal(signal, "\n");
  assert.equal(timeout, 6000);
  assert.deepEqual(scores, [1]);
});

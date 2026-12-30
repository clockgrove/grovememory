import assert from "node:assert/strict";
import { test } from "node:test";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { createTestHarness } from "wrangler";
import { makeKey, SETTINGS, serveKeys, withToken } from "../helpers/access.ts";
import type { Memory } from "../helpers/counted-worker.ts";
import { entry, secrets } from "../helpers/keys.ts";
import { workerWith } from "../helpers/worker.ts";

const settings = { ...SETTINGS, ...secrets(entry("session", "read")) };
const harness = () =>
  createTestHarness({
    workers: [workerWith(settings, "test/helpers/counted-worker.ts")],
  });

test("refused requests make zero memory calls", async (t) => {
  const key = await makeKey("one");
  t.after(serveKeys(() => [key]));
  const server = harness();
  await server.listen();
  t.after(() => server.close());
  const { MEMORY } = await server.getWorker<{ MEMORY: DurableObjectNamespace<Memory> }>().getEnv();
  const memory = MEMORY.getByName("memory");
  for (const path of ["/", "/page/overview", "/page/unknown", "/mcp", "/v1/items", "/unknown"]) {
    for (const headers of [
      {},
      withToken("invalid"),
      withToken(await key.sign({ email: "other@example.com" })),
      { Authorization: "Bearer invalid" },
    ]) {
      assert.equal((await server.fetch(path, { headers })).status, 401, path);
    }
  }
  assert.equal((await server.fetch("/healthz")).status, 200);
  assert.equal(await memory.calls(), 0);
  assert.equal((await server.fetch("/", { headers: withToken(await key.sign()) })).status, 200);
  assert.equal(await memory.calls(), 1);
});

test("made-up sign-ins reuse fresh keys without log lines", async (t) => {
  const key = await makeKey("one");
  const unknown = await makeKey("unknown");
  const wrong = await makeKey("one");
  let reads = 0;
  t.after(
    serveKeys(() => {
      reads++;
      return [key];
    }),
  );
  const server = harness();
  await server.listen();
  t.after(() => server.close());
  for (const token of ["invalid", await unknown.sign(), await wrong.sign(), await unknown.sign()]) {
    const answer = await server.fetch("/page/overview", { headers: withToken(token) });
    assert.equal(answer.status, 401);
    assert.equal(answer.headers.get("X-Log-Lines"), "0");
  }
  assert.equal(reads, 1);
});

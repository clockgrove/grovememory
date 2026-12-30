import assert from "node:assert/strict";
import { test } from "node:test";
import { GroveIndexClient } from "@clockgrove/groveindex/client";
import { signIn } from "../scripts/cloudflare.ts";
import { readCalls, reportOf, restartsIn } from "../scripts/index-log.ts";
import { type IndexCall, logged } from "../src/index-calls.ts";
import { fakeCloudflare } from "./helpers/cloudflare.ts";

const START = Date.parse("2030-01-31T08:00:00Z");
const SECRET = "paint the shed green";

test("a slow save, a refused call and a restart are read back, with no text of what was asked", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => lines.push(line));

  /** What the server answers next, and after how long. */
  let next = { ms: 0, status: 200, body: {} as object };
  const send = async () => {
    t.mock.timers.tick(next.ms);
    if (!next.status) throw new TypeError(SECRET);
    const headers = { "Server-Timing": `total;dur=${next.ms}`, "X-Request-Id": `id-${next.ms}` };
    return Response.json(next.body, { status: next.status, headers });
  };
  const index = new GroveIndexClient({
    ...{ url: "https://index.example", key: "k", retries: 0 },
    fetch: logged(send as typeof fetch),
  });
  const put = () => index.put({ id: SECRET, markdown: SECRET });
  const refused = (code: string) => ({ error: { code, message: SECRET, hint: SECRET } });

  next = { ms: 1, status: 200, body: { documents: 1, server: { restarts: 2 } } };
  await index.status();
  next = { ms: 16_000, status: 200, body: {} };
  await put();
  next = { ms: 15_000, status: 409, body: refused("store_locked") };
  await assert.rejects(put());
  next = { ms: 3, status: 503, body: refused("unavailable") };
  await assert.rejects(index.find({ words: SECRET }));
  next = { ms: 4, status: 0, body: {} };
  await assert.rejects(index.find({ words: SECRET }));
  next = { ms: 5, status: 200, body: { documents: 1, server: { restarts: 3 } } };
  await index.status();
  assert.equal(lines.length, 6);
  assert.ok(!lines.join().includes(SECRET));

  const cloud = await fakeCloudflare();
  t.after(cloud.stop);
  const account = await signIn(cloud.env);
  const period = { from: START, to: START + 60_000 };
  await assert.rejects(readCalls(account, period), /Workers Observability: Read/);
  cloud.has.permissions = ["Workers Observability Read"];
  cloud.has.logs = [...lines, JSON.stringify({ event: "another", at: new Date().toISOString() })];
  const { calls } = await readCalls(account, period);
  assert.deepEqual(
    calls,
    lines.map((line) => JSON.parse(line)),
  );
  const said = (line: string) => reportOf(calls).filter((one) => one.includes(line)).length;
  // Once as a slow save, and once each as an error.
  assert.deepEqual([said("id-16000"), said("id-15000"), said("id-3 ")], [1, 1, 1]);
  assert.deepEqual([said("Calls: 6"), said("Errors: 3")], [1, 1]);
  assert.deepEqual(restartsIn(calls), [{ at: calls.at(-1)?.at, times: 1 }]);
  assert.equal((await readCalls(account, { from: 0, to: START })).calls.length, 0);
});

test("a new version of the server counts its restarts from 0", () => {
  const calls = [4, 0, 0, 1].map((restarts, at) => ({ at: `${at}`, restarts }) as IndexCall);
  assert.deepEqual(restartsIn(calls), [{ at: "3", times: 1 }]);
});

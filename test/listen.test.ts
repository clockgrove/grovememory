import assert from "node:assert/strict";
import { setImmediate as moment } from "node:timers/promises";
import { type TestContext, test } from "node:test";
import { GONE, listen } from "../src/listen.ts";
import { FakeSocket } from "./helpers/socket.ts";

/** A listener with a clock that is moved by hand, and every connection it made. */
async function world(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2031-04-01T09:00:00Z") });
  const made: FakeSocket[] = [];
  const there = { opens: true };
  const count = { changed: 0, failed: 0 };
  const { systemClock } = await import("../src/retry.ts");
  const { again, end } = listen({
    async open() {
      const socket = new FakeSocket(there.opens);
      made.push(socket);
      return socket.asWebSocket();
    },
    clock: systemClock,
    changed: () => void count.changed++,
    failed: () => void count.failed++,
  });
  t.after(end);
  const move = async (ms: number) => {
    t.mock.timers.tick(ms);
    await moment();
    await moment();
  };
  await move(0);
  return { made, there, count, again, end, move };
}

test("each word and each new connection has the feeder look, and an answer does not", async (t) => {
  const { made, count, move } = await world(t);
  assert.equal(count.changed, 1);
  made[0]?.say("changed");
  assert.equal(count.changed, 2);
  await move(GONE / 2);
  assert.deepEqual(made[0]?.sent, ["ping"]);
  made[0]?.say("pong");
  assert.equal(count.changed, 2);
  made[0]?.dispatchEvent(new Event("close"));
  await move(0);
  assert.deepEqual([made.length, count], [2, { changed: 3, failed: 0 }]);
});

test("a connection without an answer is taken for lost, and one with answers is kept", async (t) => {
  const { made, count, move } = await world(t);
  for (const _ of "abc") {
    await move(GONE / 2);
    made[0]?.say("pong");
  }
  assert.equal(made.length, 1);
  await move(GONE / 2);
  await move(GONE / 2);
  await move(0);
  assert.deepEqual([made.length, made[0]?.isClosed, count.changed], [2, true, 2]);
});

test("one that never opens or ends at once is tried less and less, until it lasts", async (t) => {
  const { made, there, count, end, move } = await world(t);
  await move(1000);
  made[0]?.dispatchEvent(new Event("close"));
  await move(999);
  assert.equal(made.length, 1);
  there.opens = false;
  await move(1);
  assert.equal(made.length, 2);
  await move(GONE / 2);
  assert.deepEqual([made[1]?.isClosed, count.failed], [true, 1]);
  there.opens = true;
  await move(GONE / 2);
  assert.equal(made.length, 2); // it has been failing for longer than that
  await move(2000);
  assert.equal(made.length, 3);
  await move(GONE / 2);
  made[2]?.say("pong");
  made[2]?.dispatchEvent(new Event("close"));
  await move(0);
  assert.equal(made.length, 4);
  end();
  assert.equal(made[3]?.isClosed, true);
});

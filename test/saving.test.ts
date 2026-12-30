import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import test from "node:test";
import { createSaver } from "../src/saving.ts";
import { feedRun } from "./helpers/feed.ts";

test("the saver distinguishes log growth from the initial import and remembers its position", async (t) => {
  const { run, log, record } = await feedRun(t);
  const add = (uuid: string, timestamp = "2020-04-01T00:00:00.000Z") =>
    appendFile(
      log,
      JSON.stringify({
        type: "user",
        uuid,
        sessionId: "a",
        isSidechain: false,
        timestamp,
        origin: { kind: "human" },
        message: { role: "user", content: uuid },
      }) + "\n",
    );
  const pendingAtRead: string[][] = [];
  const saver = createSaver(run, {
    read: () => {
      pendingAtRead.push(saver.pending().map((message) => message.text));
    },
    interrupt: () => false,
    requestRound: () => {},
  });
  t.after(saver.stop);
  await add("first");
  await add("also-history");
  await add("live", run.started);
  saver.ask();
  await saver.over();
  await add("second");
  saver.changed(log);
  await saver.over();
  saver.changed(log);
  await saver.over();
  const messages = (await record.items()).filter((one) => one.kind === "message");
  assert.deepEqual(messages.map((one) => [one.text, !!one.live]).sort(), [
    ["also-history", false],
    ["first", false],
    ["live", true],
    ["second", true],
  ]);
  assert.deepEqual(pendingAtRead, [["first", "also-history"], [], []]);
  assert.deepEqual(saver.pending(), []);
});

test("restarting the saver after a completed item appears keeps the saved older prompt once", async (t) => {
  const { run, log, record } = await feedRun(t);
  const append = (type: string, payload: object) =>
    appendFile(
      log,
      JSON.stringify({ type, payload, timestamp: "2026-12-30T08:24:34.378Z" }) + "\n",
    );
  const scan = async () => {
    const saver = createSaver(run, {
      read: () => {},
      interrupt: () => false,
      requestRound: () => {},
    });
    try {
      saver.ask();
      await saver.over();
    } finally {
      saver.stop();
    }
    return (await record.items()).filter((m) => m.kind === "message").map((m) => m.id);
  };
  await append("session_meta", { source: "cli", id: "orchard" });
  await append("event_msg", { type: "user_message", message: "Keep the plums." });
  const first = await scan();
  assert.equal(first.length, 1);
  await append("event_msg", {
    type: "item_completed",
    item: {
      type: "UserMessage",
      id: "plums",
      content: [{ type: "text", text: "Keep the plums." }],
    },
  });
  assert.deepEqual(await scan(), first);
});

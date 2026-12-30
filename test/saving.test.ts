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

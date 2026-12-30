import assert from "node:assert/strict";
import test from "node:test";
import { SPENT } from "../src/feed-run.ts";
import { createReader } from "../src/reading.ts";
import { createSaver } from "../src/saving.ts";
import { feedRun } from "./helpers/feed.ts";

test("the reader reports a spent day once and reuses the search handle on the next day", async (t) => {
  let now = Date.parse("2031-04-01T00:00:00Z");
  const events: string[] = [];
  const { run } = await feedRun(t, {
    clock: { now: () => new Date(now), after: () => () => {} },
    mostUsd: 1,
    say: (line) => events.push(line),
    openSearch: async () => {
      events.push("open");
      return {
        search: async () => [],
        erase: async () => true,
        close: async () => {
          events.push("close");
        },
      };
    },
  });
  const saver = createSaver(run, {
    read: () => {},
    interrupt: () => false,
    requestRound: () => {},
  });
  t.after(saver.stop);
  const reader = createReader(run, saver, () => {});
  run.day.add(1);
  for (const day of [1, 1, 2, 2]) {
    now = Date.parse(`2031-04-0${day}T00:00:00Z`);
    reader.ask();
    await reader.over();
  }
  await reader.close();
  assert.deepEqual(events, [SPENT, "open", "close"]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { dayIn, daysBefore } from "../src/days.ts";
import { digestOf } from "../src/digest.ts";
import { createPageData } from "../src/page-data.ts";
import { type MadeUp, madeUp } from "../src/page-made-up.ts";

const PAGE = "https://memory.example/";
const NOW = new Date();
const TODAY = dayIn("UTC", NOW.toISOString());
const start = async (kind: MadeUp) => ({
  ...(await madeUp(kind, NOW, "UTC")),
  now: () => NOW,
});

test("a day's digest has its numbers, what failed, what waits and the page, and no words", async () => {
  const store = await start("much");
  // Four days back a step failed and an item was refused.
  const day = daysBefore(TODAY, 4);
  const [daily] = await store.days(day, day);
  assert.ok(daily);
  const text = await digestOf(store, PAGE, day);
  const { repeated, used } = daily;
  const per = ((repeated.count / repeated.of) * 100).toFixed(1);
  const { review } = await createPageData(store).decisions();
  for (const part of [
    day,
    `${repeated.count} of ${repeated.of} messages (${per} per 100, before 4.1)`,
    `${used.count} of ${used.of} `,
    "decisions, TimeoutError, 2 times",
    ": 1\n",
    `: ${review.length}\n${PAGE}\n`,
  ])
    assert.ok(text.includes(part), part);

  const words = (await store.record.items()).flatMap((item) =>
    item.kind === "message" || item.kind === "decision"
      ? [item.id, item.text, ...(item.kind === "message" ? [item.session, item.project] : [])]
      : [],
  );
  // The short ids of the invented items are parts of common words.
  for (const word of new Set(words))
    if (word && word.length > 4) assert.ok(!text.includes(word), word);
});

test("without a day it is yesterday, and it says when there is no summary or no feeder", async () => {
  const store = await start("some");
  const yesterday = daysBefore(TODAY, 1);
  assert.equal(await digestOf(store, PAGE), await digestOf(store, PAGE, yesterday));
  const lines = async (kind: MadeUp, turn = true) => {
    const store = await start(kind);
    await store.turn(turn);
    return (await digestOf(store, PAGE, TODAY)).split("\n");
  };
  assert.ok(!(await lines("some")).some((line) => line.startsWith("Now")));
  assert.ok((await lines("some", false)).includes("Now off"));
  const stale = await lines("stale");
  assert.ok(stale.some((line) => line.startsWith("Now: Not syncing, last seen 20")));
  assert.deepEqual(await lines("none"), [
    ...[`GroveMemory, ${TODAY}`, "No summary of this day", "Now: No data", "To review: 0"],
    ...[PAGE, ""],
  ]);
});

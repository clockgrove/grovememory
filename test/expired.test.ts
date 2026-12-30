import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizer } from "../src/daily.ts";
import { digestOf } from "../src/digest.ts";
import { createPageData } from "../src/page-data.ts";
import { madeUp } from "../src/page-made-up.ts";
import { score } from "../src/score.ts";
import { Event } from "../src/usage.ts";
import { day, readingOf, tap } from "./helpers/items.ts";

const original = "m1-first-d1";
const words = ["Use oak."];
const at = day(4);

async function deliveries(event: Event) {
  const store = await madeUp("none", new Date(at), "UTC");
  const { record } = store;
  await record.add({ kind: "message", id: "m1", text: "Use oak.", session: "a", saidAt: day(1) });
  for (const item of readingOf("m1", words, true)) await record.add(item);
  await record.add(tap(original, "outdated", 2));

  async function check(expired: number) {
    const items = await record.items();
    const events = [event];
    const date = event.at.slice(0, 10);
    const daily = summarizer({ events, damaged: [] }, items, "UTC")(date, at);
    const page = { ...store, now: () => new Date(at), days: async () => [daily] };
    const overview = await createPageData(page).overview({ range: "7d" });
    const digest = await digestOf(page, "https://memory.example/", date);
    const { fresh } = score(events, items, { at, heard: at, zone: "UTC" }).parts;
    assert.deepEqual(overview.measures.expired, { count: expired, of: 1 });
    assert.ok(digest.split("\n").includes(`Expired, still told: ${expired} of 1 told`), digest);
    assert.deepEqual([fresh.count, fresh.good], [1, 1 - expired]);
  }
  return { record, check };
}

test("rereading preserves an expired tool reminder on the page, in the digest and in Fresh", async () => {
  const { record, check } = await deliveries(
    Event.parse({
      v: 1,
      source: "server",
      kind: "served",
      tool: "what_holds",
      session: "b",
      at: day(3),
      decisions: [original],
      others: [],
      ms: 1,
      characters: 1,
    }),
  );
  await check(1);
  for (const item of readingOf("m1", words))
    await record.add(item.kind === "decision" ? { ...item, was: [original] } : item);
  await check(1);
});

test("a hook reminder counts from the instant the decision ends", async () => {
  for (const n of [1, 2]) {
    const { check } = await deliveries(
      Event.parse({
        v: 1,
        source: "hook",
        kind: "told",
        session: "b",
        at: day(n),
        messages: [],
        decisions: [original],
        on: "start",
        characters: 1,
        left: 0,
      }),
    );
    await check(n === 2 ? 1 : 0);
  }
});

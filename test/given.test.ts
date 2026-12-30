import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizer } from "../src/daily.ts";
import { Event } from "../src/usage.ts";
import { day, said, tap } from "./helpers/items.ts";

test("a restored one-time order counts after it ends whether told directly or quoted", () => {
  const items = [
    ...said("green", 1, { lasts: "once" }),
    tap("green", "still true", 2),
    tap("green", "outdated", 3),
  ];
  for (const delivery of [{ decisions: ["green"], messages: [] }, { messages: ["m-green"] }]) {
    const told = Event.parse({
      kind: "told",
      source: "hook",
      v: 1,
      at: day(4),
      session: "b",
      on: "UserPromptSubmit",
      characters: 1,
      left: 0,
      ...delivery,
    });
    const daily = summarizer({ events: [told], damaged: [] }, items, "UTC");
    const { count, of, cases } = daily(day(4).slice(0, 10)).toldAfterOver;
    assert.deepEqual([count, of], [1, 1]);
    assert.equal(cases[0]?.decision, "green");
    assert.equal(cases[0]?.endedAt, day(3));
  }
});

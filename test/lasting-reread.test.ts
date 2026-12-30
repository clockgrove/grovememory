import assert from "node:assert/strict";
import { test } from "node:test";
import { standings } from "../src/view.ts";
import { day, readingOf, said, shown, tap } from "./helpers/items.ts";

test("a confirmed due decision reread as lasting holds without being due", () => {
  const words = "Hang the door.";
  const first = "m-door-first-d1";
  const wait = { lasts: "until", until: "the paint dries" } as const;
  const items = [
    ...said("door", 1, { text: words }).slice(0, 1),
    ...readingOf("m-door", [words], true).map((item) => {
      if (item.kind === "decision") return { ...item, ...wait };
      if (item.kind === "reading")
        return { ...item, decisions: item.decisions.map((one) => ({ ...one, ...wait })) };
      return item;
    }),
    ...said("dry", 2),
    shown(first, "dry", "happened", "due"),
    tap(first, "still true", 3),
  ];
  assert.partialDeepStrictEqual(standings(items, { now: day(4) }).get(first), {
    state: "holds",
    confirmedAt: day(3),
    due: { at: day(2) },
  });

  const reread = readingOf("m-door", [words]).map((item) =>
    item.kind === "decision" ? { ...item, was: [first] } : item,
  );
  const lasting = standings([...items, ...reread], { now: day(9) }).get("m-door-d1");
  assert.equal(lasting?.state, "holds");
  assert.equal(lasting.confirmedAt, day(3));
  assert.equal(lasting.due, undefined);
});

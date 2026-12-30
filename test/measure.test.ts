import assert from "node:assert/strict";
import { test } from "node:test";
import type { Told } from "../evals/histories.ts";
import { inventedHistory } from "../evals/histories.ts";
import { interval, measure, score } from "../evals/measure.ts";
import { day, does, said } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";

const PLAN = [
  { key: "green", day: 1, session: "shed", settles: true, text: "green" },
  { key: "ugh", day: 2, session: "shed", settles: false, text: "ugh" },
  { key: "blue", day: 3, session: "shed-2", settles: true, text: "blue", ends: ["green"] },
];

test("a planned history says what is to be listed after each message", () => {
  const { messages, moments } = inventedHistory(PLAN);
  assert.deepEqual(
    messages.map(({ id, project }) => [id, project]),
    ["m-green", "m-ugh", "m-blue"].map((id) => [id, "shed"]),
  );
  assert.deepEqual(
    moments.map(({ holds, gone }) => [holds, gone]),
    [
      [["m-green"], []],
      [["m-green"], []],
      [["m-blue"], ["m-green"]],
    ],
  );
  // The plan itself fits together.
  assert.ok(inventedHistory().moments.length > 0);
});

test("the whole system is measured on it, and one it misses is counted", async () => {
  const { messages, moments } = inventedHistory(PLAN);
  const run = async (to: string) => {
    const writes = { green: [{}], blue: [{ does: [["replaces", to]] as [string, string][] }] };
    const { items } = await measure(messages, scripted({ writes }).models, search);
    return score(items, moments);
  };
  assert.deepEqual(await run("green"), { missing: [0, 3], outdated: [0, 1] });
  assert.deepEqual(await run("nothing"), { missing: [0, 3], outdated: [1, 1] });
  const { items } = await measure(messages, scripted({ writes: {} }).models, search);
  assert.deepEqual(score(items, moments), { missing: [3, 3], outdated: [0, 1] });
});

test("one that was narrowed or said again is there in what stands for it", () => {
  const moments = [{ at: day(3), holds: ["m-green", "m-side", "m-again"], gone: [] }];
  const items = [
    ...said("green", 1),
    ...said("side", 2, does("narrows", "green", "yes")),
    ...said("again", 3, does("again", "side")),
  ];
  assert.deepEqual(score(items, moments).missing, [0, 3]);
});

test("a message that is only shown is not read", async () => {
  const told: Told = { id: "m1", saidAt: day(1), session: "a", text: "green", context: true };
  const { models, asked } = scripted({ writes: { green: [{}] } });
  await measure([told], models, search);
  assert.equal(asked.length, 0);
});

test("what was said in a copy of a session follows what was said in the original", async () => {
  const told = (n: number, session: string) => ({ id: `m${n}`, saidAt: day(n), session });
  const { models, asked } = scripted({ writes: {} });
  const copy = {
    id: "c",
    kind: "copy",
    saidAt: day(1),
    session: "b",
    of: "a",
    until: day(1),
  } as const;
  const messages = [
    { ...told(1, "a"), text: "green" },
    { ...told(2, "b"), text: "or blue" },
  ];
  await measure(messages, models, search, undefined, [{ ...copy, text: "" }]);
  assert.equal(asked.find(({ input }) => input.message === "green")?.input.next, "or blue");
});

test("the interval of a rate", () => {
  const [low, high] = interval(3, 40).map((x) => Math.round(x * 100));
  assert.deepEqual([low, high], [3, 20]);
  assert.deepEqual(interval(0, 0), [0, 1]);
});

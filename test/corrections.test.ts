import assert from "node:assert/strict";
import { test } from "node:test";
import { changeEntries, heldEntries, historyEntries } from "../src/answers.ts";
import { toText } from "../src/answer-text.ts";
import { correct, undo } from "../src/corrections.ts";
import { dueAgain, writeDecisions } from "../src/decide.ts";
import { stepsOf } from "../src/dream.ts";
import { Progress } from "../src/failure.ts";
import type { Item } from "../src/items.ts";
import { isListed, standings } from "../src/view.ts";
import { day, does, retract, said, shown, tap } from "./helpers/items.ts";
import { type Script, scripted, search } from "./helpers/models.ts";
import { recordOf, recordWith } from "./helpers/record.ts";
import { testRedactor } from "./helpers/redactor.ts";

/** What is listed on a day, by id, with `?` when the person has to be asked first. */
const listed = (items: Item[], n = 9) =>
  [...standings(items, { at: day(n) }).values()]
    .filter(isListed)
    .map(({ decision, askFirst }) => decision.id + (askFirst ? "?" : ""))
    .toSorted();
const state = (items: Item[], id: string, n = 9) => standings(items, { at: day(n) }).get(id)?.state;
const until = (event: string) => ({ lasts: "until", until: event }) as const;
const hold = { holdsBack: true };

test("a tap is saved once under its id, however often it is sent, and never for nothing", async () => {
  const record = await recordOf(...said("green", 1));
  const sent = { id: "t1", of: "green", says: "outdated", from: "page", sampled: true } as const;
  const saved = await correct(record, sent);
  assert.deepEqual(await correct(record, sent), saved);
  const other = await correct(record, { ...sent, id: "t2", says: "still true" });
  assert.notEqual(other.id, saved.id);
  await assert.rejects(correct(record, { ...sent, says: "wrong" }), /was not saved/);
  await assert.rejects(correct(record, { ...sent, id: "m-green" }), /was not saved/);
  await assert.rejects(correct(record, { ...sent, id: "t3", of: "m-green" }), /no such decision/);
  await undo(record, other.id);
  await undo(record, other.id);
  await assert.rejects(undo(record, "green"), /no such correction/);
  const kinds = (await record.items()).map(({ kind }) => kind).toSorted();
  assert.deepEqual(kinds, ["correction", "correction", "decision", "message", "retraction"]);
  assert.equal(standings(await record.items()).get("green")?.state, "ended");
});

test("no model reads a tap or its undo", async () => {
  const asked: string[] = [];
  const names = async (text: string) => (asked.push(text), []);
  const record = await recordWith(testRedactor({ names }), ...said("green", 1));
  asked.length = 0;
  const tapped = { of: "green", says: "outdated", from: "page", sampled: false } as const;
  await undo(record, (await correct(record, tapped)).id);
  assert.deepEqual(asked, []);
});

test("still true is their word of that day: no longer stale or unsure, and not before", () => {
  const items = [
    ...said("tidy", 1, until("the shed is empty")),
    ...said("wait", 1, { ...until("the paint is dry"), ...hold }),
    ...said("oak", 1),
    ...said("pine", 2, does("replaces", "oak", "no", "unclear")),
  ];
  assert.deepEqual(listed(items, 6), ["pine", "wait?"]);
  const taps = ["tidy", "wait", "oak"].map((id) => tap(id, "still true", 6));
  assert.deepEqual(listed([...items, ...taps], 6), ["oak", "pine", "tidy", "wait"]);
  assert.deepEqual(listed([...items, ...taps], 5), ["pine", "wait?"]);
  assert.equal(standings([...items, ...taps]).get("oak")?.confirmedAt, day(6));
  // It waits again from then on, and what shows later that its event has happened still counts.
  assert.equal(state([...items, ...taps], "tidy", 10), "stale");
  const over = [...items, ...taps, ...said("next", 7), shown("tidy", "next", "happened", "yes")];
  assert.equal(state(over, "tidy"), "happened");
  // What was shown before the tap was known.
  const known = [...items, ...taps, ...said("next", 5), shown("tidy", "next", "happened", "yes")];
  assert.equal(state(known, "tidy"), "holds");
});

/** One whose time came on day 3, with what it says to do then still to be done. */
const DUE = [
  ...said("tidy", 1, until("the fair")),
  ...said("next", 3),
  shown("tidy", "next", "happened", "due"),
];

test("still true on one that is due leaves it due, until it is done or was by then", () => {
  const items = [...DUE, tap("tidy", "still true", 5), tap("tidy", "still true", 6)];
  const at = (more: Item[]) => standings([...items, ...more], { at: day(8) }).get("tidy");
  assert.partialDeepStrictEqual(at([]), {
    ...{ state: "holds", confirmedAt: day(6), due: { at: day(3) } },
  });
  const done = (n: number) => [...said("done", n), shown("tidy", "done", "happened", "yes")];
  assert.equal(at(done(7))?.state, "happened");
  assert.partialDeepStrictEqual(at(done(4)), { state: "holds", due: undefined });
  // Said again in words, it waits anew.
  const anew = said("anew", 4, { ...until("the fair"), ...does("again", "tidy") });
  assert.equal(at([...anew, tap("tidy", "still true", 2)])?.due, undefined);
});

test("outdated and only once take one that is due off the list", () => {
  assert.deepEqual(listed(DUE, 5), ["next", "tidy"]);
  assert.deepEqual(listed([...DUE, tap("tidy", "outdated", 5)], 5), ["next"]);
  assert.deepEqual(listed([...DUE, tap("tidy", "only once", 5)], 5), ["next"]);
});

test("outdated ends it at the tap, and saying it again later makes it hold again", () => {
  const items = [...said("green", 1), tap("green", "outdated", 4)];
  assert.deepEqual([listed(items, 3), listed(items, 4)], [["green"], []]);
  assert.equal(state(items, "green"), "ended");
  const again = said("green2", 6, does("again", "green"));
  assert.deepEqual(
    [listed([...items, ...again], 5), listed([...items, ...again])],
    [[], ["green"]],
  );
  // Words from before the tap that are read only after it do not undo it.
  const before = said("green2", 3, does("again", "green"));
  assert.deepEqual(listed([...items, ...before]), []);
  assert.deepEqual(listed([...items, tap("green", "still true", 5)]), ["green"]);
});

test("only once and wrong count at every time, and what they had taken away comes back", () => {
  const items = [
    ...said("green", 1),
    ...said("blue", 2, does("replaces", "green", "yes")),
    ...said("red", 2, until("the fair")),
  ];
  assert.deepEqual(listed(items, 3), ["blue", "red"]);
  for (const says of ["only once", "wrong"] as const) {
    const taps = [tap("blue", says, 8), tap("red", says, 8)];
    assert.deepEqual(listed([...items, ...taps], 3), ["green"], says);
    const kept = says === "wrong" ? undefined : "once";
    assert.deepEqual(
      [state([...items, ...taps], "blue"), state([...items, ...taps], "red")],
      [kept, kept],
    );
  }
  assert.equal(
    heldEntries([...items, tap("blue", "only once", 8)], { show: "once" }).entries.length,
    1,
  );
});

test("a tap on one that was replaced leaves what took its place, unless it is still true", () => {
  const items = [...said("green", 1), ...said("blue", 2, does("replaces", "green", "yes"))];
  assert.deepEqual(listed([...items, tap("green", "outdated", 4)]), ["blue"]);
  assert.deepEqual(listed([...items, tap("green", "wrong", 4)]), ["blue"]);
  const back = [...items, tap("green", "still true", 4)];
  assert.deepEqual([listed(back, 3), listed(back)], [["blue"], ["green"]]);
  const [first] = [...standings(back).values()];
  assert.deepEqual(
    first?.before.map(({ id }) => id),
    ["blue"],
  );
  // And there again.
  assert.deepEqual(listed([...back, tap("blue", "still true", 5)]), ["blue"]);
  // One that was only narrowed stands in the fuller sentence, which has the new day.
  const fuller = [...said("green", 1), ...said("green-hinges", 2, does("narrows", "green", "yes"))];
  const kept = [...fuller, tap("green", "still true", 4)];
  assert.deepEqual(listed(kept), ["green-hinges"]);
  assert.equal(standings(kept).get("green-hinges")?.confirmedAt, day(4));
});

test("a rule that is outdated does not come back when what stood in for it is over", () => {
  const items = [
    ...said("no-ladder", 1, hold),
    ...said("ladder", 2, { ...until("the roof is done"), ...does("replaces", "no-ladder") }),
  ];
  const tapped = [...items, tap("no-ladder", "outdated", 3)];
  assert.deepEqual([listed(items), listed(tapped)], [["no-ladder"], []]);
  assert.deepEqual(listed(tapped, 3), ["ladder"]);
  assert.deepEqual(listed([...items, tap("ladder", "outdated", 3)], 3), ["no-ladder"]);
});

test("what a tap says of a decision counts for those that had only said it again", () => {
  const items = [
    ...said("green", 1),
    ...said("green2", 2, does("again", "green")),
    ...said("green3", 3, does("again", "green2")),
  ];
  const each = (...taps: Item[]) => listed([...items, ...taps]);
  for (const says of ["outdated", "only once", "wrong"] as const) {
    assert.deepEqual(each(tap("green", says, 4)), [], says);
    // Said after the tap, it is chosen anew.
    const later = said("green4", 6, does("again", "green"));
    assert.equal(each(tap("green", says, 4), ...later).length, 1, says);
  }
  // Of the later one, how it stands is how the line stands. What it was is about its own message.
  assert.deepEqual(each(tap("green2", "outdated", 4)), []);
  assert.deepEqual(each(tap("green3", "wrong", 4)), ["green"]);
  assert.equal(standings([...items, tap("green3", "wrong", 4)]).get("green")?.confirmedAt, day(2));
  assert.equal(
    standings([...items, tap("green3", "still true", 4)]).get("green")?.confirmedAt,
    day(4),
  );
});

test("one that has already ended is no more over, and is back when it is still true", () => {
  const items = [
    ...said("green", 1),
    ...said("off", 2, { lasts: "once", ...does("ends", "green", "yes") }),
    ...said("paint", 1, { lasts: "once" }),
    ...said("maybe", 1, { lasts: "leaning" }),
  ];
  const all = (says: "still true" | "outdated") => [
    ...items,
    ...["green", "paint", "maybe"].map((id) => tap(id, says, 4)),
  ];
  assert.deepEqual(listed(all("outdated")), []);
  assert.deepEqual(
    [state(all("outdated"), "paint"), state(all("outdated"), "maybe")],
    ["once", "ended"],
  );
  assert.deepEqual(
    [listed(all("still true"), 3), listed(all("still true"))],
    [[], ["green", "maybe", "paint"]],
  );
  assert.equal(standings(all("still true")).get("paint")?.decision.lasts, "standing");
});

test("of two taps the newer wins, and taking one back leaves the other", () => {
  const items = said("green", 1);
  const [true3, wrong5] = [tap("green", "still true", 3), tap("green", "wrong", 5)];
  assert.deepEqual(listed([...items, true3, wrong5]), []);
  assert.deepEqual(listed([...items, true3, wrong5, retract(true3.id)]), []);
  assert.deepEqual(listed([...items, true3, wrong5, retract(wrong5.id)]), ["green"]);
  const [out3, true5] = [tap("green", "outdated", 3), tap("green", "still true", 5)];
  assert.deepEqual(
    [listed([...items, true5, out3], 4), listed([...items, true5, out3])],
    [[], ["green"]],
  );
  assert.deepEqual(listed([...items, out3, true5, retract(out3.id)], 4), ["green"]);
  assert.deepEqual(listed([...items, out3, true5, retract(true5.id)]), []);
  // Wrong is no longer said once they say otherwise.
  const [wrong3, out5] = [tap("green", "wrong", 3), tap("green", "outdated", 5)];
  assert.deepEqual(
    [listed([...items, wrong3, out5], 4), listed([...items, wrong3, out5])],
    [["green"], []],
  );
});

test("the tools say what the person tapped, and what changed by it", () => {
  const items = said("green", 1);
  const change = (one: Item) =>
    changeEntries({ items, now: day(5) }, { items: [...items, one], now: day(5) }).entries;
  assert.equal(change(tap("green", "outdated", 4))[0]?.change, "ends");
  assert.match(
    change(tap("green", "wrong", 4))[0]?.withdrawnBecause ?? "",
    /they never decided it/,
  );
  const [entry] = historyEntries([...items, tap("green", "only once", 4)], "green");
  assert.match(
    entry ? toText(entry) : "",
    /the person said of this entry on 2031-04-04: only once/,
  );
  assert.throws(() => historyEntries([...items, tap("green", "wrong", 4)], "green"), /withdrawn/);
});

/** Reads the messages, corrects what came of them, and reads again. */
async function readAgain(writes: Script["writes"], anew: Script["writes"], of: string[]) {
  const [first] = said("x", 1, {}, { id: "m1", text: "paint it green and oil the hinges" });
  const [second] = said("y", 2, {}, { id: "m2", text: "go on" });
  const record = await recordOf(first as Item, second as Item);
  const run = async (script: Script) => {
    const { models, asked } = scripted(script);
    await writeDecisions(record, search, models, { progress: new Progress() });
    return asked;
  };
  await run({ writes });
  const taps = [];
  for (const id of of)
    taps.push(await correct(record, { of: id, says: "wrong", from: "page", sampled: false }));
  return { record, taps, asked: await run({ writes: anew }), run };
}
const texts = (items: Item[]) =>
  [...standings(items).values()].filter(isListed).map(({ decision }) => decision.text);
const BOTH = {
  "paint it green and oil the hinges": [{ sentence: "Oil it." }, { sentence: "Green." }],
};
const ANEW = {
  "paint it green and oil the hinges": [{ sentence: "The hinges are oiled yearly." }],
};

test("wrong has its message judged again, beside what else was read from it, which stays", async () => {
  const { record, taps, asked, run } = await readAgain(BOTH, ANEW, ["m1-d1"]);
  const [write, ...more] = asked.filter(({ what }) => what === "write");
  assert.deepEqual([write?.input.wrong, write?.input.kept, more], [["Oil it."], ["Green."], []]);
  assert.deepEqual(texts(await record.items()).toSorted(), [
    "Green.",
    "The hinges are oiled yearly.",
  ]);
  const waiting = (items: Item[]) =>
    stepsOf({
      record,
      search,
      models: scripted({ writes: {} }).models,
      messages: [],
      repositories: new Map(),
      now: day(3),
    }).map((step) => step.waiting(items, 0));
  const isAnew = (one: Item) => "after" in one && one.after !== undefined;
  const items = await record.items();
  // It waits until it is read, and is no second message for what is asked about later.
  const before = items.filter((one) => !isAnew(one));
  assert.deepEqual([waiting(before)[1], waiting(items)[1]], [1, 0]);
  const asks = { ...shown("m1-d2", "x", "open"), until: "m1" } as Item;
  const unread = { ...items.find(({ id }) => id === "m2"), id: "m3", saidAt: day(3) } as Item;
  assert.equal(waiting([...items, asks, unread])[2], waiting([...before, asks, unread])[2]);
  // It is read again once.
  assert.deepEqual(await run({ writes: ANEW }), []);
  // Taken back, the first reading is there again, alone.
  await undo(record, taps[0]?.id ?? "");
  assert.deepEqual(texts(await record.items()).toSorted(), ["Green.", "Oil it."]);
  assert.deepEqual(await run({ writes: ANEW }), []);
});

test("when all from a message is wrong, no reading brings back what another one was told of", async () => {
  const { record, asked } = await readAgain(BOTH, {}, ["m1-d1", "m1-d2"]);
  const writes = asked.filter(({ what }) => what === "write");
  assert.deepEqual(
    writes.map(({ input }) => [input.wrong.toSorted(), input.kept]),
    [
      [["Green.", "Oil it."], []],
      [["Green.", "Oil it."], []],
    ],
  );
  assert.deepEqual(texts(await record.items()), []);
});

test("what is read again and is wrong too is read once more, until the first is taken back", async () => {
  const { record, taps, run } = await readAgain(BOTH, ANEW, ["m1-d1"]);
  const anew = [...standings(await record.items()).values()].find(({ decision }) => decision.after);
  await correct(record, {
    ...{ of: anew?.decision.id ?? "", says: "wrong", from: "page", sampled: false },
  });
  const third = { "paint it green and oil the hinges": [{ sentence: "The hinges squeak." }] };
  const asked = await run({ writes: third });
  assert.deepEqual(asked.find(({ what }) => what === "write")?.input.wrong, [
    "Oil it.",
    "The hinges are oiled yearly.",
  ]);
  assert.deepEqual(texts(await record.items()).toSorted(), ["Green.", "The hinges squeak."]);
  await undo(record, taps[0]?.id ?? "");
  assert.deepEqual(texts(await record.items()).toSorted(), ["Green.", "Oil it."]);
  assert.deepEqual(dueAgain(await record.items()), []);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { readEvidence, READERS } from "../src/evidence.ts";
import type { Item } from "../src/items.ts";
import { isListed, standings } from "../src/view.ts";
import { day, said } from "./helpers/items.ts";
import { type Script, scripted } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";

const wait = said("wait", 1, { lasts: "until", until: "the paint is dry", holdsBack: true });
const idea = said("maybe green", 1, { lasts: "leaning" }).map((one) => ({
  ...one,
  id: one.id.replace(" ", "-"),
  ...(one.kind === "decision" && { message: "m-maybe-green" }),
})) as Item[];
const next = (n: number, answering: string, session = "a") =>
  said(`next${n}`, n, { lasts: "once" }, { answering, session }).slice(0, 1);

async function read(shows: Script["shows"], items: Item[], now = day(9), answers = {}) {
  const record = await recordOf(...items);
  const { models, asked } = scripted({ writes: {}, ...(shows && { shows }), answers });
  const run = (at = now) => readEvidence(record, models, { now: at });
  await run();
  const listed = async (n = 3) =>
    [...standings(await record.items(), { at: day(n) }).values()]
      .filter(isListed)
      .map(({ decision }) => decision.text);
  return { record, run, asked, listed };
}

test("a session's word that the event has happened ends what waited for it, once it is checked", async () => {
  const items = [...wait, ...next(2, "The paint is dry.")];
  const shows = { wait: ["happened", "The paint is dry."] } as Script["shows"];
  const { listed, asked, run } = await read(shows, items);
  assert.deepEqual(await listed(), []);
  assert.deepEqual(
    asked.map(({ model }) => model),
    [READERS.reader, READERS.checker],
  );
  // Each day is read once.
  await run();
  assert.equal(asked.length, 2);
  const differ = { [READERS.checker]: "no", [READERS.third]: "no" };
  assert.deepEqual(await (await read(shows, items, day(9), differ)).listed(), ["wait"]);
});

test("what a session is to do once the event has happened stays as due, until a later day shows it done", async () => {
  const items = [...wait, ...next(2, "Done."), ...next(3, "Done.")];
  const answers = { [READERS.checker]: ["due", "yes"] as ("due" | "yes")[] };
  const { asked, listed, record, run } = await read(
    { wait: ["happened", "Done."] },
    items,
    day(3),
    answers,
  );
  assert.equal(standings(await record.items(), { now: day(3) }).get("wait")?.due?.at, day(2));
  await run(day(4));
  const [first, second] = asked.filter(({ what }) => what === "watch");
  assert.notEqual(second?.input.decisions[0].until, first?.input.decisions[0].until);
  assert.deepEqual([await listed(2), await listed(3)], [["wait"], []]);
  // The reader can say so itself: the checker still decides, and once it is due that is news no more.
  const own = await read({ wait: ["due", "Done."] }, items, day(4), {
    [READERS.checker]: ["due", "yes"],
  });
  const still = standings(await own.record.items(), { now: day(4) }).get("wait");
  assert.deepEqual([still?.state, still?.due?.at, still?.shown?.became], ["holds", day(2), "open"]);
});

test("an event that no later entry shows has not happened", async () => {
  const items = [...wait, ...next(2, "Still wet.")];
  assert.deepEqual(await (await read({ wait: ["happened"] }, items)).listed(), ["wait"]);
  const today = next(2, "Still wet.").map((one) => ({
    ...one,
    saidAt: "2031-04-01T10:00:00.000Z",
  }));
  const before = { wait: ["happened", "wait"] } as Script["shows"];
  assert.deepEqual(await (await read(before, [...wait, ...today])).listed(), ["wait"]);
});

test("a leaning that was taken up and let stand is written as decided, by the reply that shows it", async () => {
  const shows = {
    "maybe green": ["taken up", "I painted it green.", "The door is green."],
  } as Script["shows"];
  const { record, listed } = await read(shows, [...idea, ...next(2, "I painted it green.")]);
  assert.deepEqual(await listed(), ["The door is green."]);
  const up = await record.get("maybe-green-up");
  assert.partialDeepStrictEqual(up, { lasts: "standing", message: "m-next2", saidAt: day(2) });
});

test("a day is read once it is over, and only for what is still open", async () => {
  const items = [...wait, ...next(2, "Still wet."), ...next(3, "Dry now.")];
  const { asked, run } = await read({ wait: ["open", "Still wet."] }, items, day(3));
  assert.equal(asked.length, 1);
  await run(day(4));
  assert.equal(asked.length, 2);
  const other = await read({}, [...said("green", 1), ...next(2, "Fine.")]);
  assert.equal(other.asked.length, 0);
});

test("a leaning that is taken up does what it was to do, once that is checked", async () => {
  const red = said("red", 1).map((one) => ({
    ...one,
    saidAt: "2031-04-01T08:00:00.000Z",
  })) as Item[];
  const lean = idea.map((one) =>
    one.kind === "decision" ? { ...one, does: [{ to: "red", how: "replaces", checked: [] }] } : one,
  ) as Item[];
  const shows = {
    "maybe green": ["taken up", "I painted it green.", "The door is green."],
  } as Script["shows"];
  const items = [...red, ...lean, ...next(2, "I painted it green.")];
  const { listed, asked } = await read(shows, items);
  assert.deepEqual(await listed(), ["The door is green."]);
  assert.equal(asked.find(({ what }) => what === "check")?.input.claims[0].earlier.says, "red");
  const no = { [READERS.checker]: "no", [READERS.third]: "no" };
  assert.deepEqual(await (await read(shows, items, day(9), no)).listed(), [
    "red",
    "The door is green.",
  ]);
});

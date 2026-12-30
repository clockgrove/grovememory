import assert from "node:assert/strict";
import { test } from "node:test";
import { changeEntries } from "../src/answers.ts";
import type { Evidence, Item } from "../src/items.ts";
import { isListed, standings } from "../src/view.ts";
import { day, does, late, retract, said, shown } from "./helpers/items.ts";

/** What is listed on a day, by id, with `?` when the person has to be asked first. */
const listed = (items: Item[], n = 9) =>
  [...standings(items, { at: day(n) }).values()]
    .filter(isListed)
    .map(({ decision, askFirst }) => decision.id + (askFirst ? "?" : ""));
const until = (event: string) => ({ lasts: "until", until: event }) as const;
const hold = { holdsBack: true };

test("a decision narrowed or replaced leaves one line, and its chain is kept", () => {
  const items = [
    ...said("green", 1),
    ...said("green-not-hinges", 2, does("narrows", "green", "yes")),
    ...said("blue", 3, does("replaces", "green-not-hinges", "yes")),
  ];
  assert.deepEqual(listed(items), ["blue"]);
  const before = standings(items)
    .get("blue")
    ?.before.map(({ id }) => id);
  assert.deepEqual(before, ["green-not-hinges", "green"]);
  // As it was then, and with the later one withdrawn as a mistake.
  assert.deepEqual(listed(items, 1), ["green"]);
  assert.deepEqual(listed([...items, retract("blue")]), ["green-not-hinges"]);
});

test("one said again stays one line with the new day, and holds again when it had ended", () => {
  const twice = [...said("green", 1), ...said("green2", 4, does("again", "green"))];
  assert.deepEqual(listed(twice), ["green"]);
  assert.equal(standings(twice).get("green")?.confirmedAt, day(4));
  const back = [
    ...said("green", 1),
    ...said("off", 2, { lasts: "once", ...does("ends", "green", "yes") }),
    ...said("green2", 4, does("again", "green")),
  ];
  assert.deepEqual(listed(back, 3), []);
  assert.deepEqual(listed(back), ["green"]);
});

test("an order for one occasion and a leaning are not listed, and a leaning changes nothing", () => {
  const items = [
    ...said("green", 1),
    ...said("paint", 2, { lasts: "once" }),
    ...said("maybe-blue", 3, { lasts: "leaning", ...does("replaces", "green", "yes") }),
  ];
  assert.deepEqual(listed(items), ["green"]);
});

test("evidence ends only what names its own end, and the person's later word brings it back", () => {
  const items = [
    ...said("wait", 1, { ...until("the paint is dry"), ...hold }),
    ...said("no-ladder", 1, hold),
    ...said("next", 2),
    shown("wait", "next", "happened", "yes"),
    shown("no-ladder", "next", "happened", "yes"),
  ];
  assert.deepEqual(listed(items), ["no-ladder", "next"]);
  const again = [...items, ...said("wait2", 3, does("again", "wait"))];
  assert.deepEqual(listed(again, 5).toSorted(), ["next", "no-ladder", "wait"]);
});

test("only what lasts until an event gets stale, unless something still says that it waits", () => {
  const items = [
    ...said("green", 1),
    ...said("tidy", 1, until("the shed is empty")),
    ...said("wait", 1, { ...until("the paint is dry"), ...hold }),
  ];
  assert.deepEqual(listed(items, 4), ["green", "tidy", "wait"]);
  assert.deepEqual(listed(items, 5).toSorted(), ["green", "wait?"]);
  const open = [...items, ...said("next", 3), shown("tidy", "next", "open")];
  assert.deepEqual(listed(open, 6).toSorted(), ["green", "next", "tidy", "wait?"]);
});

test("what is due is listed for as long as a wait, from when its time came, and is no hold any more", () => {
  const wait = said("wait", 1, { lasts: "until", until: "x", holdsBack: true });
  const items = [...wait, ...said("later", 4), shown("wait", "later", "happened", "due")];
  const at = (n: number, more: Item[] = []) => standings([...items, ...more], { now: day(n) });
  assert.partialDeepStrictEqual(at(6).get("wait"), { state: "holds", due: { at: day(4) } });
  assert.partialDeepStrictEqual(at(8).get("wait"), { state: "stale", askFirst: false });
  // What cannot tell whether it is done takes it off no list, and the person's later word counts anew.
  const doubt = [...said("next", 5), shown("wait", "next", "happened", "no", "unclear")];
  assert.partialDeepStrictEqual(at(6, doubt).get("wait"), { state: "holds", due: { at: day(4) } });
  const anew = at(6, said("anew", 5, { lasts: "until", until: "x", ...does("again", "wait") }));
  assert.equal(anew.get("wait")?.due, undefined);
  const change = changeEntries({ items: wait, now: day(3) }, { items, now: day(5) }).entries.find(
    ({ id }) => id === "wait",
  );
  assert.equal(change?.change, "now due");
});

test("a choice carried out is marked as in place and stays", () => {
  const items = [...said("green", 1), ...said("next", 2), shown("green", "next", "in place")];
  assert.deepEqual(listed(items), ["green", "next"]);
  assert.equal(standings(items).get("green")?.shown?.became, "in place");
});

test("where two readers differ a third decides, and what it cannot tell leaves all but a hold", () => {
  const after = (...answers: ("yes" | "no" | "unclear")[]) =>
    listed([
      ...said("green", 1),
      ...said("no-ladder", 1, hold),
      ...said("one", 2, { lasts: "once", ...does("ends", "green", ...answers) }),
      ...said("two", 2, { lasts: "once", ...does("ends", "no-ladder", ...answers) }),
    ]).toSorted();
  assert.deepEqual(after("yes"), []);
  assert.deepEqual(after("no", "yes"), []);
  assert.deepEqual(after("no", "no"), ["green", "no-ladder"]);
  assert.deepEqual(after("no", "unclear"), ["no-ladder?"]);
});

test("the person's newer word wins in whatever order the record learned it", () => {
  const items = [
    ...said("blue", 3, does("replaces", "green", "yes")),
    ...said("red", 4, does("replaces", "green", "yes")),
    ...said("green", 1),
  ];
  assert.deepEqual(listed(items), ["red"]);
  assert.deepEqual(listed(items.toReversed()), ["red"]);
});

/** One with more than one thing that it does. */
const both = (id: string, n: number, ...all: ReturnType<typeof does>[]) =>
  said(id, n, { does: all.flatMap((one) => one.does) });

test("going back to an earlier choice lists it once, in place of what had replaced it", () => {
  const before = [...said("green", 1), ...said("blue", 2, does("replaces", "green", "yes"))];
  const [again, instead] = [does("again", "green"), does("replaces", "blue", "yes")];
  for (const back of [[again], [again, instead], [instead, again]])
    assert.deepEqual(listed([...before, ...both("back", 3, ...back)]), ["back"]);
  // One that repeats a decision and takes another's place is not hidden as a repeat.
  const other = [...said("green", 1), ...said("oak", 2)];
  const one = both("green-pine", 3, again, does("replaces", "oak", "yes"));
  assert.deepEqual(listed([...other, ...one]), ["green-pine"]);
});

test("a rule comes back when what took its place for a time is over, and an order never ends it", () => {
  const rule = said("no-ladder", 1, hold);
  const ladder = said("ladder", 2, {
    ...until("the roof is done"),
    ...does("replaces", "no-ladder"),
  });
  const during = [...rule, ...ladder];
  assert.deepEqual(listed(during, 2), ["ladder"]);
  const done = [...during, ...said("next", 3), shown("ladder", "next", "happened", "yes")];
  assert.deepEqual(listed(done, 4), ["no-ladder", "next"]);
  // Also when nothing tells any more, and when the person ends it. Not when they end the rule itself.
  assert.deepEqual(listed(during, 9), ["no-ladder"]);
  const end = (id: string) => said("end", 3, { lasts: "once", ...does("ends", id, "yes") });
  assert.deepEqual(listed([...during, ...end("ladder")], 3), ["no-ladder"]);
  assert.deepEqual(listed([...during, ...end("no-ladder")], 3), []);
  const always = said("always", 3, does("replaces", "ladder", "yes"));
  assert.deepEqual(listed([...during, ...always]), ["always"]);
  const today = said("today", 2, { lasts: "once", ...does("replaces", "no-ladder", "yes") });
  assert.deepEqual(listed([...rule, ...today]), ["no-ladder"]);
});

test("an idea that is said again as decided is listed", () => {
  const items = [
    ...said("maybe-green", 1, { lasts: "leaning" }),
    ...said("green", 2, does("again", "maybe-green")),
  ];
  assert.deepEqual(listed(items), ["green"]);
});

test("an order for one occasion that is said again as a rule is listed", () => {
  const items = [
    ...said("sweep-now", 1, { lasts: "once" }),
    ...said("sweep-daily", 2, does("again", "sweep-now")),
  ];
  assert.deepEqual(listed(items), ["sweep-daily"]);
});

test("work on GitHub that is not what is waited for takes back nothing that a session showed", () => {
  const item = (id: string, more: object) => ({ ...late, id, ...more }) as Item;
  const items = [
    ...said("wait", 1, { lasts: "until", until: "x" }),
    ...said("later", 5),
    shown("wait", "later", "open"),
    item("github-1-2031-04-06", {
      ...{ kind: "events", project: "shed", address: "robin/shed", saidAt: day(6) },
      events: [{ what: "issue", which: "#1", title: "A lamp", became: "completed", at: day(6) }],
    }),
    item("events-1", {
      ...{ kind: "evidence", until: "github-1-2031-04-06", by: "reader" },
      shows: [
        {
          ...{ decision: "wait", became: "unclear", checked: [] },
          event: { of: "github-1-2031-04-06", n: 0 },
        },
      ],
    }),
  ];
  const wait = standings(items, { now: day(7) }).get("wait");
  assert.partialDeepStrictEqual(wait, { state: "holds", shown: { became: "open" } });
});

test("a day that does not tell takes back nothing, and the person's later word outweighs its entries", () => {
  const wait = said("wait", 1, { ...until("the paint is dry"), ...hold });
  const open = [...said("next", 3), shown("wait", "next", "open")];
  const silent = [...said("later", 4), shown("wait", "later", "unclear")];
  assert.ok(listed([...wait, ...open, ...silent], 6).includes("wait"));
  // Read to the end of day 5, but written on day 2, before they said on day 3 that it still holds.
  const [end] = said("end", 5);
  const early = { ...shown("wait", "end", "happened", "yes"), shows: [] as never[] };
  const [show] = (shown("wait", "next2", "happened", "yes") as Evidence).shows;
  const items = [
    ...wait,
    ...said("next2", 2).slice(0, 1),
    ...said("still", 3, { ...until("the paint is dry"), ...does("again", "wait") }),
    end as Item,
    { ...early, shows: [show] } as Item,
  ];
  assert.deepEqual(listed(items, 5), ["wait"]);
});

test("a hold stays, to ask first, when the third reader cannot tell whether its event has happened", () => {
  const items = [
    ...said("wait", 1, { ...until("the paint is dry"), ...hold }),
    ...said("next", 2),
    shown("wait", "next", "happened", "no", "unclear"),
  ];
  assert.deepEqual(listed(items, 2), ["wait?", "next"]);
});

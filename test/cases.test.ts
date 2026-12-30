import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { casesOf, scoreCases } from "../evals/cases.ts";
import type { Item } from "../src/items.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, does, late, retract, said, shown, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

/** Received when it was tapped, so that the record of that time can be told. */
const tapped = (...[of, says, n, more]: Parameters<typeof tap>) =>
  tap(of, says, n, { receivedAt: day(n), ...more });
/** Items that were in the record by the day they were said. */
const known = (items: Item[]) => items.map((one) => ({ ...one, receivedAt: day(1) }));
const NAMES = ["ash", "birch", "cedar", "elm", "fir", "larch", "maple", "oak", "pine", "yew"];
/** One message each, in a session of its own, and a tap on what was read from it. */
const many = (says: Parameters<typeof tap>[1] = "outdated") =>
  NAMES.flatMap((name) => [
    ...known(
      said(name, 1, { text: `The ${name} is felled.` }, { session: name, text: `fell ${name}` }),
    ),
    tapped(name, says, 3),
  ]);
/** The names whose case is in practice. */
const PRACTICE = casesOf(many()).practice.map(({ id }) => id);
const SEALED = NAMES.filter((name) => !PRACTICE.includes(name));
const [open = "", open2 = ""] = PRACTICE;
const [closed = ""] = SEALED;

test("a case has the message, what it answered, what followed, what was made of it and by whom", () => {
  const reading = { ...late, id: "r", kind: "reading", message: `m-${open}`, decisions: [] };
  const [message, decision] = said(
    open,
    1,
    { text: "It is felled." },
    { text: open, answering: "Fell it?" },
  );
  const next = said("next", 2, {}, { text: "thanks", answering: "Done." });
  const items = [
    ...known([message, decision, { ...reading, by: "maker/writer d1" }, ...next] as Item[]),
    ...known(said("off", 2, { lasts: "once", ...does("ends", open, "no", "unclear") })),
    tapped(open, "still true", 5, { sampled: true }),
  ];
  const [found] = casesOf(items).practice;
  assert.deepEqual(
    [found?.says, found?.at, found?.sampled, found?.message.text, found?.message.answering],
    ["still true", day(5), true, open, "Fell it?"],
  );
  assert.deepEqual(found?.followed, { reply: "Done.", next: "thanks" });
  // As it stood before the tap.
  assert.deepEqual([found?.system.text, found?.system.state], ["It is felled.", "unsure"]);
  assert.deepEqual(found?.system.by, ["maker/writer d1", "1"]);
});

test("the reader of what ended a decision is among those who judged it", () => {
  const until = { lasts: "until", until: "the fair" } as const;
  const items = [
    ...known([...said(open, 1, until), ...said("next", 2), shown(open, "next", "happened", "yes")]),
    tapped(open, "still true", 5),
  ];
  assert.deepEqual(casesOf(items).practice[0]?.system.by, ["reader", "1"]);
  assert.equal(casesOf(items).practice[0]?.system.due, false);
});

test("a case says when what the memory had was due", () => {
  const until = { lasts: "until", until: "the fair" } as const;
  const items = known([
    ...said(open, 1, until),
    ...said("next", 3),
    shown(open, "next", "happened", "due"),
  ]);
  const [found] = casesOf([...items, tapped(open, "still true", 5)]).practice;
  assert.deepEqual([found?.system.state, found?.system.due], ["holds", true]);
});

test("what the record learned only after the tap is not what it had said", () => {
  const [message, blue] = said("blue", 2, does("replaces", open, "yes"));
  const learned = [message, blue].map((one) => ({ ...one, receivedAt: day(6) }) as Item);
  const items = [...known(said(open, 1)), tapped(open, "outdated", 5), ...learned];
  assert.equal(casesOf(items).practice[0]?.system.state, "holds");
});

test("a message's cases are all on one side, and of the sealed ones only totals are given", () => {
  assert.ok(PRACTICE.length && SEALED.length);
  const { practice, sealed } = casesOf(many());
  assert.equal(practice.length + sealed.outdated, NAMES.length);
  const [message, first] = known(said(closed, 1));
  const second = { ...first, id: `${closed}-2` } as Item;
  const items = [message as Item, first as Item, second];
  const both = casesOf([
    ...items,
    tapped(closed, "wrong", 3),
    tapped(`${closed}-2`, "outdated", 3),
  ]);
  assert.deepEqual([both.practice, both.sealed.wrong, both.sealed.outdated], [[], 1, 1]);
});

test("a practice case does not show the sealed one that followed it", () => {
  const items = known([
    ...said(open, 1),
    ...said(closed, 2, {}, { text: "hidden words", answering: "hidden reply" }),
  ]);
  const before = [...items, tapped(open, "outdated", 4)];
  assert.deepEqual(casesOf(before).practice[0]?.followed, {
    ...{ reply: "hidden reply", next: "hidden words" },
  });
  const { practice } = casesOf([...before, tapped(closed, "wrong", 4)]);
  assert.equal(practice.length, 1);
  assert.doesNotMatch(JSON.stringify(practice), /hidden/);
});

test("only a tap that counts is a case, and only random ones, once each, make the rate", () => {
  const items = known([...said(open, 1), ...said(open2, 1), ...said(closed, 1)]);
  const drawn = { sampled: true };
  const taken = tapped(open, "outdated", 3, drawn);
  assert.deepEqual(casesOf([...items, taken, retract(taken.id)]).practice, []);
  const wrong = [tapped(open, "still true", 3, drawn), tapped(open, "wrong", 5, drawn)];
  const only = casesOf([...items, ...wrong]);
  assert.deepEqual([only.practice.map(({ says }) => says), only.sample], [["wrong"], [0, 1]]);
  // It was listed at the first tap, which is right, and by the system's own word also at the second.
  const twice = [tapped(open, "still true", 3, drawn), tapped(open, "still true", 5, drawn)];
  const rest = [tapped(open2, "outdated", 3), tapped(closed, "still true", 3, drawn)];
  assert.deepEqual(casesOf([...items, ...twice, ...rest]).sample, [2, 2]);
  // A first tap that changed how it stands says nothing for the system.
  const until = { lasts: "until", until: "the fair" } as const;
  const stale = known(said(open, 1, until));
  const again = [tapped(open, "still true", 6), tapped(open, "still true", 7, drawn)];
  assert.deepEqual(casesOf([...stale, ...again]).sample, [0, 1]);
});

test("a decision that was read again for a correction has a case of its own", () => {
  const anew = {
    ...said(open, 1)[1],
    id: "anew",
    after: `t-${open}-3`,
    receivedAt: day(4),
  } as Item;
  const items = [
    ...known(said(open, 1)),
    tapped(open, "wrong", 3),
    anew,
    tapped("anew", "still true", 5),
  ];
  assert.deepEqual(
    casesOf(items).practice.map(({ id, says }) => [id, says]),
    [
      [open, "wrong"],
      ["anew", "still true"],
    ],
  );
});

test("another run is scored by what it lists of each message, apart for the two sides", () => {
  const items = many().map((one) => (one.kind === "correction" ? { ...one, sampled: true } : one));
  const run = NAMES.flatMap((name) => said(name, 1));
  const of = [PRACTICE.length, SEALED.length] as const;
  const wrong = { practice: [0, of[0]], sealed: [0, of[1]], sample: [0, NAMES.length], untold: 0 };
  assert.deepEqual(scoreCases(items, run), wrong);
  // One that finds what ended the first of either side.
  const ends = [open, closed].flatMap((name) =>
    said(`no-${name}`, 2, { lasts: "once", ...does("ends", name, "yes") }),
  );
  const { practice, sealed, sample } = scoreCases(items, [...run, ...ends]);
  assert.deepEqual(
    [practice, sealed, sample],
    [
      [1, of[0]],
      [1, of[1]],
      [2, NAMES.length],
    ],
  );
  // What else is listed from the message hides what became of this one.
  const other = { ...known(said(open, 1))[1], id: "other" } as Item;
  assert.equal(scoreCases([...items, other], run).untold, 1);
});

test("the command prints no word and no id of a sealed case, also when it fails", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cases-"));
  t.after(() => rm(dir, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(dir), testRedactor());
  for (const { receivedAt: _, ...item } of many()) await record.add(item);
  const run = (...args: string[]) => {
    const env = { ...process.env, GROVEMEMORY_DIR: dir };
    const { stdout, stderr, status } = spawnSync("node", ["evals/cases.ts", ...args], { env });
    return { status, out: `${stdout}${stderr}` };
  };
  const said = (out: string) => NAMES.filter((name) => out.includes(name)).toSorted();
  const { status, out } = run();
  assert.deepEqual([status, said(out)], [0, PRACTICE.toSorted()]);
  assert.match(out, new RegExp(`"outdated": ${SEALED.length}`));

  // A file that cannot be read is quoted by the reader's own error.
  const [folder = ""] = await readdir(join(dir, "items"));
  const path = join(dir, "items", folder, `m-${closed}.md`);
  await writeFile(path, (await readFile(path, "utf8")).replace("session: ", "session: [broken "));
  const alias = join(dir, "checkout");
  await symlink(join(import.meta.dirname, ".."), alias, "dir");
  const linked = spawnSync("node", [join(alias, "evals/cases.ts")], {
    env: { ...process.env, GROVEMEMORY_DIR: dir },
  });
  assert.deepEqual([linked.status, said(`${linked.stdout}${linked.stderr}`)], [1, []]);
  for (const args of [[], ["--measure"]]) {
    const failed = run(...args);
    assert.deepEqual([failed.status, said(failed.out)], [1, []]);
    assert.match(failed.out, /It could not be done/);
  }
});

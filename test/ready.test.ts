import assert from "node:assert/strict";
import { appendFile, cp, mkdtemp, rm, symlink, watch, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, type TestContext, test } from "node:test";
import { changeEntries, heldEntries } from "../src/answers.ts";
import { openHolding } from "../src/holding.ts";
import type { Decision, Item } from "../src/items.ts";
import { eventsOf } from "../src/noticed.ts";
import { openRecord } from "../src/open.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, does, readingOf, retract, said, shown, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

let folder: string;
let ready: Ready;
let record: MemoryRecord;
const open = (redactor = testRedactor()) =>
  new MemoryRecord(new LocalFolder(folder), redactor, undefined, undefined, ready.changing);
beforeEach(async (t) => {
  folder = await mkdtemp(join(tmpdir(), "ready-"));
  ready = new Ready(folder);
  record = open();
  (t as TestContext).after(async () => {
    await ready.over();
    await rm(folder, { recursive: true });
  });
});
const add = async (...items: Item[]) => {
  for (const { receivedAt: _, ...item } of items) await record.add(item);
};
const texts = () => JSON.stringify([...(ready.held(["shed"]) ?? [])]);
const held = (now?: string, project = "shed") =>
  ready
    .held([project], now)
    ?.get(project)
    ?.map(({ entry }) => entry.id);

test("it lists what the record does, now and when only the time has passed", async () => {
  const until = { lasts: "until", until: "the paint is dry" } as const;
  const items = [
    ...said("green", 1),
    ...said("wet", 2, { ...until, ...does("replaces", "green") }),
    ...said("careful", 2, { ...until, holdsBack: true, applies: ["shed", "gate"] }),
    ...said("fence", 2, { applies: ["fence"] }),
    ...said("oak", 2, { applies: "everywhere" }),
    ...said("elm", 3, does("replaces", "oak")),
    ...said("later", 5, until),
    shown("wet", "later", "open"),
    ...said("idea", 4, { lasts: "leaning" }),
  ];
  await add(...items);
  await ready.make(record, () => day(4));
  const all = await record.items();
  for (const project of ["shed", "gate", "fence", "none"])
    for (const n of [4, 5, 6, 8, 9, 20])
      assert.deepEqual(
        held(day(n), project)?.sort(),
        heldEntries(all, { project, now: day(n) })
          .entries.map(({ id }) => id)
          .sort(),
        `${project} ${n}`,
      );
  // The time did change something.
  assert.notDeepEqual(held(day(4)), held(day(9)));
});

test("a decision that something new may have ended is not given, even before it is made again", async () => {
  await add(
    ...said("green", 1),
    ...said("blue", 2, does("replaces", "green")),
    ...said("oak", 3),
    ...said("elm", 4),
    ...said("ash", 5),
    ...said("fir", 6, { lasts: "until", until: "it is done" }),
    ...said("beech", 7),
    ...said("yew", 8),
  );
  await ready.make(record, () => day(8));
  const news: Item[][] = [
    // It names the one that blue took the place of.
    said("red", 9, does("ends", "green")).slice(1),
    said("doubted", 9, does("ends", "oak", "no", "no")).slice(1),
    [tap("elm", "outdated", 9)],
    [retract("ash")],
    [shown("fir", "yew", "happened")],
    [shown("beech", "yew", "open")],
  ];
  const done = news.flat().map((item) => ready.changing(item, record, false));
  assert.deepEqual(held(day(8)), ["oak", "beech", "yew"]);
  // None of them was written after all.
  for (const one of done) one(false);
  assert.equal(held(day(8))?.length, 7);
});

test("what the first reading gave stands no more once there is a second, and nothing counts twice", async () => {
  const [message] = said("green", 1) as [Item];
  await add(message, ...readingOf(message.id, ["It is green."], true));
  await ready.make(record, () => day(4));
  assert.deepEqual(held(day(4)), ["m-green-first-d1"]);
  const before = { items: await record.items(), now: day(4) };

  const [reading, decision] = readingOf(message.id, ["It is green."]) as [Item, Decision];
  await add(reading);
  assert.deepEqual(held(day(4)), []); // also before it is made again
  await add({ ...decision, was: ["m-green-first-d1"] });
  await ready.make(record, () => day(4));
  assert.deepEqual(held(day(4)), ["m-green-d1"]);
  const items = await record.items();
  assert.deepEqual(changeEntries(before, { items, now: day(4) }).entries, []);

  // What another session did to the first is done to the one that stands for it, and only once.
  const ended = eventsOf([...items, ...said("no", 5, does("ends", "m-green-first-d1", "yes"))]);
  assert.deepEqual(
    ended.flatMap((one) => (one.kind === "decision_ended" ? [one.decision] : [])),
    ["m-green-d1"],
  );
});

test("what is added is in it once nothing is under way, and a text redacted again is gone from it", async () => {
  await add(...said("green", 1, { text: "Paint it for Elm" }), ...said("oak", 2));
  await ready.over();
  assert.deepEqual(held(), ["green", "oak"]);
  await add(...said("red", 3, does("ends", "oak")));
  await ready.over();
  assert.deepEqual(held(), ["green", "red"]);

  const typed = (await record.items()).filter(({ kind }) => kind === "message");
  await open(testRedactor({ names: ["Elm"] })).redo(typed);
  assert.doesNotMatch(texts(), /Elm/);
  await ready.over();
  assert.match(texts(), /Paint it for \[person:/);
});

test("of two that make it at once, the one that read the record earlier does not win", async () => {
  await add(...said("green", 1));
  await ready.over();
  const slow = open();
  const read = slow.items.bind(slow);
  let isFirst = true;
  slow.items = async () => {
    const items = await read();
    if (isFirst) {
      isFirst = false;
      await add(...said("red", 2, does("ends", "green")));
      await ready.over();
    }
    return items;
  };
  await ready.make(slow);
  assert.deepEqual(held(), ["red"]);
});

test("what a process that stopped left behind is found, and made good", async () => {
  await add(...said("green", 1));
  await ready.over();
  ready.changing(retract("green"), record, false);
  assert.equal(ready.state(), "ready"); // this process is at work still
  const db = new DatabaseSync(join(folder, "holding.db"));
  db.exec(`UPDATE pending SET pid = ${2 ** 30}`);
  db.close();
  assert.deepEqual([ready.state(), held()], ["left", []]);
  await ready.make(record);
  assert.deepEqual([ready.state(), held()], ["ready", ["green"]]);
});

test("without its file, or with a damaged one, there is nothing until it is made again", async () => {
  await add(...said("green", 1));
  await ready.over();
  for (const spoil of [
    () => ready.delete(),
    () => writeFile(join(folder, "holding.db"), "x".repeat(5000)),
  ]) {
    await spoil();
    assert.equal(held(), undefined);
    await ready.make(record);
    assert.deepEqual(held(), ["green"]);
  }
  // It can't be told of a change now, so it goes, and the item is written all the same.
  await writeFile(join(folder, "holding.db"), "x".repeat(5000));
  await add(...said("oak", 2));
  await ready.over();
  assert.deepEqual(held(), ["green", "oak"]);
});

test("any opened record keeps it, and the hook has it made when that was cut off", async () => {
  await add(...said("green", 1), ...said("oak", 2));
  await ready.over();
  const env = { ...process.env, GROVEMEMORY_DIR: folder, GROVEMEMORY_BRIEF_DIR: "" };
  const changes = watch(folder)[Symbol.asyncIterator]();
  /** Until it is made from all there is, by whomever. */
  const isMade = async () => {
    while (held()?.length !== 1 || ready.state() !== "ready") await changes.next();
  };
  const { receivedAt: _, ...gone } = retract("green");
  const other = openRecord(env, testRedactor());
  await other.add(gone);
  assert.deepEqual(held(), ["oak"]);
  await isMade();
  await other.finishChanges();

  ready.changing(retract("oak"), record, false);
  const db = new DatabaseSync(join(folder, "holding.db"));
  db.exec(`UPDATE pending SET pid = ${2 ** 30}`);
  db.close();
  const { list } = await openHolding(env);
  assert.deepEqual((await list([], 5000)).decisions, []);
  await isMade();
  await changes.return?.();
});

test("what other code made is made again, when that code has a part in it", async () => {
  await add(...said("green", 1));
  await ready.over();
  const root = join(import.meta.dirname, "..");
  /** How the file is to a copy of this code with one of its files changed. */
  const stateWith = async (changed: string) => {
    const copy = join(folder, changed);
    for (const part of ["src", "package.json"])
      await cp(join(root, part), join(copy, part), { recursive: true });
    await symlink(join(root, "node_modules"), join(copy, "node_modules"));
    await appendFile(join(copy, "src", changed), "\n// changed");
    const { Ready: Other } = await import(join(copy, "src/ready.ts"));
    return new Other(folder).state();
  };
  assert.equal(await stateWith("feed.ts"), "ready");
  assert.equal(await stateWith("view.ts"), "missing");
});

test("repeat redaction finishes the hook copy before returning", async () => {
  const messages = said("green", 1, {}, { project: "shed" }).filter(
    (item) => item.kind === "message",
  );
  await add(...messages);
  assert.equal(ready.state(), "missing");
  const changed = open(testRedactor({ remove: ["shed"] }));
  assert.deepEqual(await changed.redo(messages), { changed: 1, failures: {} });
  assert.equal(ready.state(), "ready");
});

test("timed decision in the hook list uses the configured zone", async () => {
  const limit = { lasts: "until", applies: "everywhere", holdsBack: true } as const;
  await add(
    ...said("dock", 1, { ...limit, until: "a few hours", untilAt: "2099-01-01T18:40:00.000Z" }),
    ...said("gate", 2, { ...limit, until: "the ferry arrives" }),
  );
  await ready.make(record);
  const hook = await openHolding({
    GROVEMEMORY_DIR: folder,
    GROVEMEMORY_TIME_ZONE: "America/Los_Angeles",
  });
  const { text } = await hook.list([], 5000);
  assert.match(text, /dock \(until Jan 1, 2099, 10:40 AM PST\)/);
  assert.match(text, /gate \(until: the ferry arrives\)/);
});

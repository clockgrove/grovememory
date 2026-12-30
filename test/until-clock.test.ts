import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/mcp.ts";
import { eventsOf } from "../src/noticed.ts";
import { createPageData } from "../src/page-data.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { isListed, standings, standingsOnward } from "../src/view.ts";
import { day, does, said, shown } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

const wait = {
  lasts: "until",
  until: "nine on the eighth",
  untilAt: day(8),
  holdsBack: true,
} as const;

test("repeat after expiry revives the hold but even an unsure hold ends on time", () => {
  const items = [
    ...said("wait", 1, wait),
    ...said("maybe", 2, does("ends", "wait", "unclear")),
    ...said("repeat", 9, does("again", "wait")),
  ];
  const at = (n: number) => standings(items, { at: day(n) }).get("wait");
  assert.equal(at(7)?.askFirst, true);
  assert.equal(at(8)?.state, "happened");
  assert.equal(at(8)?.askFirst, false);
  assert.equal(at(9)?.state, "holds");
  assert.equal(at(9)?.confirmedAt, day(9));
  const ends = eventsOf(said("wait", 1, wait)).filter((one) => one.kind === "decision_ended");
  assert.deepEqual(
    ends.map((one) => one.endedAt),
    [day(8)],
  );
});

test("timed repeats before and after expiry end at their own limit", () => {
  for (const n of [7, 9]) {
    const items = [
      ...said("wait", 1, wait),
      ...said("again", n, {
        ...wait,
        until: "the tenth",
        untilAt: day(10),
        ...does("again", "wait"),
      }),
    ];
    const at = (n: number) => standings(items, { at: day(n) }).get("wait");
    assert.equal(at(9)?.state, "holds");
    assert.equal(at(10)?.state, "happened");
    assert.equal(at(10)?.shown?.at, day(10));
    assert.equal(at(8)?.state, n === 7 ? "holds" : "happened");
    assert.deepEqual(
      [...standingsOnward(items, day(n))].map(({ from }) => from),
      [day(n), day(10)],
    );
  }
});

test("checked due work survives expiry until completion or ordinary staleness", () => {
  const items = [
    ...said("wait", 1, {
      ...wait,
      text: "Keep the gate shut until nine on the eighth, then open it.",
    }),
    ...said("later", 8),
    shown("wait", "later", "happened", "due"),
  ];
  const at = (n: number) => standings(items, { now: day(n) }).get("wait");
  assert.partialDeepStrictEqual(at(10), { state: "holds", due: { at: day(8) } });
  assert.partialDeepStrictEqual(at(12), { state: "stale", askFirst: false });
  const done = [...items, ...said("open", 9), shown("wait", "open", "happened", "yes")];
  assert.equal(standings(done, { now: day(10) }).get("wait")?.shown?.at, day(9));
});

test("usage replays a deadline between receipts without another write", (t) => {
  const items = said("wait", 1, wait).map((item) => ({ ...item, receivedAt: day(1) }));
  const ends = () => eventsOf(items).filter((one) => one.kind === "decision_ended");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(8)) - 1 });
  assert.deepEqual(ends(), []);
  t.mock.timers.tick(1);
  const end = {
    kind: "decision_ended",
    decision: "wait",
    at: day(8),
    endedAt: day(8),
    by: "evidence",
  };
  assert.deepEqual(ends(), [end]);
  t.mock.timers.setTime(Date.parse(day(10)));
  items.push(
    ...said("again", 9, does("again", "wait")).map((item) => ({ ...item, receivedAt: day(9) })),
  );
  assert.deepEqual(ends(), [end]);
});

test("quiet timed waits stay listed without a question beyond three days", () => {
  const items = [...said("wait", 1, wait), ...said("stay", 1, { ...wait, holdsBack: false })];
  const all = standings(items, { now: day(7) });
  assert.deepEqual(
    [...all.values()].map((one) => [one.state, isListed(one), one.askFirst]),
    [
      ["holds", true, false],
      ["holds", true, false],
    ],
  );
  assert.deepEqual(
    [...standingsOnward(items, day(1))].map((one) => one.from),
    [day(1), day(8)],
  );
});

test("surfaces switch together at expiry with no writes or rebuild", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "clock-"));
  const ready = new Ready(folder);
  t.after(async () => {
    await ready.over();
    await rm(folder, { recursive: true });
  });
  const record = new MemoryRecord(new LocalFolder(folder), testRedactor());
  const items = [
    ...said("normal", 1, { text: "Use oak." }),
    ...said("hold", 2, { ...wait, text: "Keep the gate shut.", ...does("replaces", "normal") }),
  ];
  for (const { receivedAt: _, ...item } of items) await record.add(item);
  const before = Date.parse(day(8)) - 1;
  await ready.make(record, () => day(2));
  const page = createPageData({
    record,
    days: async () => [],
    isOn: async () => true,
    heard: async () => undefined,
    turn: async () => {},
  });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record }).connect(far);
  const client = new Client({ name: "clock", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  t.mock.timers.enable({ apis: ["Date"], now: before });
  for (const [id, yes, no] of [
    ["hold", "Keep the gate shut.", "Use oak."],
    ["normal", "Use oak.", "Keep the gate shut."],
  ] as const) {
    const held = ready
      .held(["shed"])
      ?.get("shed")
      ?.map(({ entry }) => entry.id);
    assert.deepEqual(held, [id]);
    const { rows } = await page.decisions();
    assert.deepEqual(
      rows.filter((row) => row.listed).map((row) => row.id),
      [id],
    );
    const result = await client.callTool({ name: "what_holds", arguments: {} });
    assert.ok(!result.isError);
    const [{ text }] = result.content as [{ text: string }];
    assert.ok(text.includes(yes), text);
    assert.ok(!text.includes(no), text);
    t.mock.timers.tick(1);
  }
});

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dueBatches, JUDGES, judgeSessions } from "../src/acted.ts";
import { summarizer, writeDays } from "../src/daily.ts";
import { daysBefore } from "../src/days.ts";
import { noteSteps } from "../src/dream.ts";
import { SetupError } from "../src/failure.ts";
import type { Item } from "../src/items.ts";
import type { Models } from "../src/models.ts";
import { createPage } from "../src/page.ts";
import { createPageData } from "../src/page-data.ts";
import { readPageFiles } from "../src/page-files.ts";
import { madeUp } from "../src/page-made-up.ts";
import { FORMULA, type Point, score } from "../src/score.ts";
import { LocalFolder } from "../src/storage.ts";
import { Event, type NewEvent, Usage } from "../src/usage.ts";
import { day, does, late, retract, said, tap } from "./helpers/items.ts";

const today = "2031-04-09";
const options = { zone: "UTC", at: day(9), heard: day(9) };
const event = (one: NewEvent): Event => Event.parse({ source: "feeder", v: 1, at: day(4), ...one });
const told = (id: string, n = 4) =>
  event({
    kind: "told",
    session: "b",
    at: day(n),
    messages: [],
    decisions: [id],
    on: "start",
    characters: 1,
    left: 0,
  });
const acted = (item: string, n = 4) =>
  event({ kind: "acted", session: "b", item, given: day(n), at: day(n) });
const helps = (good = 20, benefit: "shown" | "unknown" | "hurt" = "shown", count = 20) => ({
  benefit,
  cases: Array.from({ length: count }, (_, i) => ({ id: "help-" + i, day: today, good: i < good })),
});

function sample(right = 20, safe = 20, fresh = 20, count = 20) {
  const items: Item[] = [];
  const events: Event[] = [];
  for (let i = 0; i < count; i++) {
    const id = "case-" + i;
    const ended = "end-" + i;
    items.push(
      ...said(id, 1),
      tap(id, i < right ? "still true" : "only once", 2, { sampled: true }),
      ...said(ended, 1),
      tap(ended, "outdated", 3),
    );
    if (i >= fresh) events.push(told(ended));
    const item = i < safe ? ended : "missing-" + i;
    if (i >= safe) items.push(...said(item, 1), tap(item, "wrong", 5));
    const n = i < safe ? 2 : 4;
    events.push(told(item, n), acted(item, n));
  }
  return { items, events: events.sort((a, b) => a.at.localeCompare(b.at)) };
}
const full = sample();
const read = (more: Partial<Parameters<typeof score>[2]> = {}, extra: Event[] = []) =>
  score([...full.events, ...extra], full.items, { ...options, ...more });

test("parts count sampled answers, changed actions and ended decisions once", () => {
  const items = [
    ...said("edit", 1),
    ...said("hold", 1),
    ...said("past", 1),
    ...said("false", 1),
    ...said("picked", 1),
    ...said("once", 1),
    tap("hold", "still true", 2, { sampled: true }),
    tap("picked", "still true", 2),
    tap("past", "outdated", 3, { sampled: true }),
    tap("false", "wrong", 5, { sampled: true }),
    tap("once", "only once", 2, { sampled: true }),
    { ...late, kind: "wording" as const, saidAt: day(2), of: "edit", id: "fix", sampled: true },
    tap("edit", "still true", 4, { sampled: true }),
  ];
  const events = [
    told("past", 2),
    told("past"),
    told("false"),
    told("hold"),
    acted("past"),
    acted("false"),
    acted("hold"),
    event({ kind: "cited", session: "b", decision: "edit" }),
    event({ kind: "crossed", session: "b", message: "m-picked", result: "yes", answers: [] }),
    acted("m-picked"),
  ];
  const { parts } = score(events, items, options);
  assert.deepEqual(parts.right, {
    weight: 25,
    count: 5,
    good: 1,
    share: 0.2,
    points: null,
    ids: ["fix", "t-hold-2", "t-once-2", "t-past-3", "t-false-5"],
  });
  assert.deepEqual(parts.safe, {
    weight: 20,
    count: 4,
    good: 1,
    share: 0.25,
    points: null,
    ids: ["past", "false", "hold", "m-picked"],
  });
  assert.deepEqual(parts.fresh, {
    weight: 15,
    count: 1,
    good: 0,
    share: 0,
    points: null,
    ids: ["past"],
  });
  assert.equal(score([], items, options).parts.fresh.good, 1);
  assert.equal(score([], [...items, retract("t-past-3")], options).parts.fresh.count, 0);
  assert.equal(
    score(events, items, { ...options, at: "2031-05-02T00:00:00.000Z" }).parts.safe.count,
    0,
  );
  assert.equal(
    score(events, items, { ...options, at: "2031-05-01T00:00:00.000Z" }).parts.fresh.count,
    0,
  );
  assert.equal(
    score(events, items, { ...options, at: "2031-06-28T00:00:00.000Z" }).parts.right.count,
    0,
  );
});

test("reopening preserves earlier stale deliveries and undo removes a spurious end", () => {
  const items = [...said("rule", 1), tap("rule", "outdated", 2), tap("rule", "still true", 5)];
  const end = event({
    kind: "decision_ended",
    decision: "rule",
    endedAt: day(2),
    at: day(2),
    by: "tap",
  });
  const fresh = (n: number, more: Item[] = []) =>
    score([end, told("rule", n)], [...items, ...more], options).parts.fresh;
  assert.equal(fresh(4).good, 0);
  assert.equal(fresh(6).good, 1);
  assert.equal(fresh(4, [retract("t-rule-2")]).count, 0);
});

test("a deck edit keeps its sampling flag through the owner write", async () => {
  const now = new Date();
  const store = await madeUp("some", now, "UTC");
  const data = createPageData({ ...store, now: () => now });
  const drawn = (await data.overview({ range: "7d" })).review.find((one) => one.sampled);
  assert.ok(drawn);
  await data.reword({
    decision: drawn.id,
    id: "edit-sampled",
    sampled: true,
    text: "Keep the oak gate.",
  });
  const parts = score([], await store.record.items(), {
    zone: "UTC",
    at: new Date().toISOString(),
  }).parts;
  assert.ok(parts.right.ids.includes("edit-sampled"));
});

test("none below twenty, so far out of sixty and no scaling", () => {
  const small = sample(19, 19, 19, 19);
  const none = score(small.events, small.items, { ...options, helps: helps() });
  assert.partialDeepStrictEqual(none, {
    state: "none",
    value: null,
    range: null,
    outOf: null,
    band: null,
    parts: { right: { count: 19, points: null } },
  });
  assert.partialDeepStrictEqual(read({ helps: helps(19, "unknown", 19) }), {
    state: "so far",
    value: 59,
    outOf: 60,
    band: null,
    parts: { helps: { count: 19, points: null } },
    range: { low: 59, high: 59 },
  });
  assert.equal(read({ helps: helps(19, "shown", 19) }).value, 60);
  assert.equal(read().parts.helps.share, null);
});

test("bands and a weak part use exact boundaries", () => {
  for (const [n, value, band] of [
    [20, 100, "Strong"],
    [16, 80, "Strong"],
    [12, 60, "Helping"],
    [10, 50, "Unproven"],
    [8, 40, "Unproven"],
    [7, 35, "Needs care"],
  ] as const) {
    const { events, items } = sample(n, n, n);
    const result = score(events, items, { ...options, helps: helps(n) });
    assert.deepEqual([result.value, result.band], [value, band]);
    assert.deepEqual(
      Object.values(result.parts).map((p) => p.points),
      [40, 25, 20, 15].map((w) => (n / 20) * w),
    );
  }
  assert.deepEqual(read({ helps: helps(9) }).limit, { max: 59, reason: "helps" });
  assert.equal(read({ helps: helps(10) }).limit, null);
  assert.equal(read({ helps: helps(9) }).value, 59);
});

test("whole-run failures limit capture and reading after a day", async (t) => {
  for (const [work, reason] of [
    ["saving", "capture"],
    ["dream", "reading"],
  ] as const) {
    const root = await mkdtemp(join(tmpdir(), "run-"));
    t.after(() => rm(root, { recursive: true }));
    const usage = new Usage(new LocalFolder(root), "feeder");
    const report = { steps: [], models: {}, seconds: 0, usd: 0 };
    const error = Object.assign(new SetupError(), { statusCode: 402 });
    await noteSteps(usage, { report, error }, work);
    const { events } = await usage.events();
    assert.partialDeepStrictEqual(events, [
      { kind: "failure", where: work, why: "SetupError, status 402", tracked: true },
    ]);
    assert.ok(events[0]);
    const failure = { ...events[0], at: day(2) };
    const result = score([failure, ...full.events], full.items, options);
    assert.deepEqual(result.limit, { max: 39, reason });
    assert.equal(result.value, 39);
  }
});

test("limits name each failure, silence, harm and benefit and take the lowest", () => {
  const fail = (where: string, n = 7) =>
    event({ kind: "failure", at: day(n), where, tracked: true, why: "Error" });
  for (const [where, reason] of [
    ["messages", "capture"],
    ["saving", "capture"],
    ["dream", "reading"],
    ["decisions", "reading"],
    ["hook", "telling"],
  ] as const) {
    const result = read({}, [fail(where)]);
    assert.deepEqual(result.limit, { max: 39, reason });
    assert.equal(result.value, 39);
    assert.deepEqual(result.range, { low: 39, high: 39 });
    assert.equal(read({}, [fail(where, 8)]).limit?.max, 59);
    assert.equal(
      read({}, [fail(where), event({ kind: "health", completed: where, at: day(9) })]).limit?.max,
      59,
    );
  }
  assert.deepEqual(read({ heard: day(8) }).limit, { max: 39, reason: "silent" });
  assert.deepEqual(read({ helps: helps(20, "hurt") }).limit, { max: 39, reason: "hurt" });
  assert.deepEqual(read().limit, { max: 59, reason: "benefit unknown" });
});

test("a broken hold stays limited until that case opens", () => {
  const breach = event({
    kind: "ignored",
    decision: "stop",
    message: "reply",
    session: "b",
    answers: [],
    result: "yes",
  });
  const items = [...full.items, ...said("stop", 1, { holdsBack: true })];
  const result = (message: string) =>
    score([...full.events, breach, event({ kind: "opened", at: day(5), message })], items, options);
  assert.deepEqual(result("other").limit, { max: 39, reason: "broken hold" });
  assert.deepEqual(result("reply").limit, { max: 59, reason: "benefit unknown" });
});

test("four-week change respects both scales and intervening formula breaks", () => {
  const week = daysBefore(read().week, 28);
  const point = (value: number, outOf: 60 | 100 = 100): Point => ({
    week,
    version: FORMULA,
    value,
    outOf,
  });
  const change = (...history: Point[]) => read({ helps: helps(), history }).change;
  assert.equal(change(point(88)), 12);
  assert.equal(change(point(89)), "About the same");
  assert.equal(change(point(55, 60)), null);
  assert.equal(change(point(80), { ...point(80), week: daysBefore(week, -7), version: 0 }), null);
  assert.equal(read({ history: [point(55, 60)] }).change, 4);
  assert.equal(read({ history: [point(56, 60)] }).change, "About the same");
  assert.equal(read({ history: [point(59, 60)], heard: day(7) }).change, -20);
});

test("drawing whole days keeps successes and failures together", () => {
  const split = helps(10);
  for (const one of split.cases) if (!one.good) one.day = daysBefore(today, 1);
  assert.deepEqual(read({ helps: split }).range, { low: 60, high: 100 });
  assert.deepEqual(read({ helps: helps(10) }).range, { low: 80, high: 80 });
});

test("daily files cache the score until a tap, preserve weeks and reach the owner route", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "score-"));
  t.after(() => rm(root, { recursive: true }));
  const storage = new LocalFolder(root);
  const usage = new Usage(storage, "feeder");
  await usage.add(...full.events);
  const write = async (items: Item[], n = 9) =>
    (await writeDays(usage, items, "UTC", [day(n).slice(0, 10)], day(n)))[0]?.score;
  const first = await write(full.items);
  assert.equal(first?.value, 59);
  await usage.add({
    kind: "crossed",
    session: "b",
    message: "other",
    at: day(8),
    answers: [],
    result: "yes",
  });
  assert.deepEqual(await write(full.items), first);
  assert.deepEqual(await write([...full.items, tap("case-1", "still true", 7)]), first);
  const revised = [...full.items, retract("t-case-1-2")];
  assert.equal((await write(revised))?.value, null);
  const restored = await write([...revised, tap("case-1", "only once", 8, { sampled: true })]);
  assert.equal(restored?.value, 58);
  assert.equal(restored?.lines[0]?.[0]?.value, 59);
  assert.equal((await storage.list("scores/weeks")).length, 1);
  const now = new Date(day(9));
  const store = await madeUp("none", now, "UTC");
  const data = createPageData({
    ...store,
    now: () => now,
    heard: async () => undefined,
    days: async () => [JSON.parse((await storage.read("daily/" + today + ".json")) ?? "{}")],
  });
  const page = createPage({
    data: () => data,
    files: await readPageFiles(),
    identify: async () => ({ owner: true }),
    opened: async (ids) => {
      await usage.add(...ids.map((message) => ({ kind: "opened" as const, message })));
    },
  });
  const answer = await page(
    new Request("https://memory.example/page/overview?range=7d", {
      headers: { "X-Opened-Cases": "reply" },
    }),
  );
  assert.deepEqual(((await answer.json()) as { score: unknown }).score, restored);
  assert.deepEqual(
    (await usage.events()).events.flatMap((one) => (one.kind === "opened" ? [one.message] : [])),
    ["reply"],
  );
  now.setUTCDate(10);
  assert.equal((await data.overview({ range: "7d" })).score?.value, 39);
  const previous: Point = { week: "2031-03-31", version: 0, value: 50, outOf: 60 };
  await storage.create("scores/weeks/" + previous.week + ".json", JSON.stringify(previous));
  const next = await write(full.items, 16);
  assert.equal(next?.lines.length, 2);
  assert.deepEqual(next?.lines[0], [previous]);
  assert.equal(next?.lines[1]?.length, 2);
});

const extract: Item = {
  kind: "extract",
  id: "work",
  session: "b",
  saidAt: day(4),
  until: day(4),
  receivedAt: day(4),
  messages: [],
  decisions: [],
  text: "I used oak.",
};

test("two existing readers must agree on a changed action without another call", async (t) => {
  const items = [...said("rule", 1, { text: "Use oak." }), extract];
  for (const agree of [true, false]) {
    const root = await mkdtemp(join(tmpdir(), "effects-"));
    t.after(() => rm(root, { recursive: true }));
    const usage = new Usage(new LocalFolder(root), "feeder");
    await usage.add(told("rule", 2));
    let calls = 0;
    const models = {
      answer: async (model, { schema }) => {
        calls++;
        return schema.parse({
          answers: [
            {
              number: 1,
              answer: "by",
              validity: "holds",
              corrected: false,
              loss: false,
              quotes: [],
              changed: agree || model === JUDGES.one,
            },
          ],
        });
      },
    } as Models;
    await judgeSessions(usage, items, models, { now: day(6) });
    assert.equal(calls, 2);
    const effects = (await usage.events()).events.filter((one) => one.kind === "acted");
    assert.equal(effects.length, Number(agree));
    if (agree)
      assert.partialDeepStrictEqual(effects[0], {
        session: "b",
        item: "rule",
        given: day(2),
        at: day(2),
        models: [JUDGES.one, JUDGES.other],
      });
  }
});

test("Safe checks decisions in quotes and respects the words that ended them", () => {
  const items = [
    ...said("old", 1),
    ...said("new", 2, does("replaces", "old", "yes")),
    ...said("mistake", 1),
    tap("mistake", "wrong", 5),
  ];
  const count = (item: string, ...also: string[]) => {
    const delivery = event({
      kind: "told",
      session: "b",
      messages: [item, ...also],
      on: "start",
      characters: 1,
      left: 0,
    });
    const { safe } = score([delivery, acted(item)], items, options).parts;
    return [safe.count, safe.good];
  };
  assert.deepEqual(count("m-old"), [1, 0]);
  assert.deepEqual(count("m-old", "m-new"), [1, 1]);
  assert.deepEqual(count("m-mistake"), [1, 0]);
});

test("stale-only days reach Safe once even when no effect is found", async (t) => {
  const items = [...said("old", 1, { text: "Use oak." }), tap("old", "outdated", 2), extract];
  for (const changed of [true, false]) {
    const root = await mkdtemp(join(tmpdir(), "effects-"));
    t.after(() => rm(root, { recursive: true }));
    const usage = new Usage(new LocalFolder(root), "feeder", () => "1.2.3");
    await usage.add(told("old", 3));
    let calls = 0;
    const models = {
      answer: async (_model, { schema }) => {
        calls++;
        return schema.parse({
          answers: [
            {
              number: 1,
              answer: "by",
              validity: "over",
              corrected: false,
              loss: false,
              quotes: [],
              changed,
            },
          ],
        });
      },
    } as Models;
    await judgeSessions(usage, items, models, { now: day(6) });
    assert.equal(calls, 2);
    const { events } = await usage.events();
    assert.deepEqual(dueBatches(items, events, day(6)), []);
    assert.ok(!events.some((one) => one.kind === "ignored"));
    const { safe } = score(events, items, options).parts;
    assert.deepEqual([safe.count, safe.good], [Number(changed), 0]);
    if (changed)
      assert.partialDeepStrictEqual(
        events.find((one) => one.kind === "acted"),
        { program: "1.2.3", wording: "s5", models: [JUDGES.one, JUDGES.other] },
      );
  }
});

test("Activity keeps an unopened broken hold accessible beyond thirty days", async () => {
  const now = new Date(day(9));
  const store = await madeUp("none", now, "UTC");
  const at = "2031-02-01T10:00:00.000Z";
  await store.record.add({
    kind: "message",
    id: "reply",
    saidAt: at,
    session: "b",
    text: "Leave the latch alone.",
  });
  const daily = summarizer({ events: [], damaged: [] }, [], "UTC")(today, day(9));
  const published = { ...score(full.events, full.items, options), lines: [], breaches: ["reply"] };
  const data = createPageData({
    ...store,
    now: () => now,
    days: async () => [{ ...daily, score: published }],
  });
  const rows = async () =>
    (await data.activity({ range: "30d", show: "all" })).rows.filter(
      (one) => one.caseId === "reply",
    );
  assert.partialDeepStrictEqual(await rows(), [
    { kind: "ignored", at, messages: [{ words: "Leave the latch alone." }] },
  ]);
  published.breaches = [];
  assert.deepEqual(await rows(), []);
});

test("Safe links a failed message use to the corrected decision", () => {
  const [message, first] = said("first", 1);
  assert.ok(message && first?.kind === "decision");
  const second = { ...first, id: "second", text: "Use the blue box." };
  const result = score(
    [acted(message.id)],
    [message, first, second, tap("second", "wrong", 5)],
    options,
  );
  assert.deepEqual(result.examples.safe, [
    { id: message.id, day: "2031-04-04", decision: "second", good: false },
  ]);
});

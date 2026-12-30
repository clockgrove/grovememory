import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizer } from "../src/daily.ts";
import { createPageData, type Feed } from "../src/page-data.ts";
import { madeUp } from "../src/page-made-up.ts";
import { createPage } from "../src/page.ts";
import { readPageFiles } from "../src/page-files.ts";
import { Event } from "../src/usage.ts";
import { readingOf, said } from "./helpers/items.ts";

const now = new Date("2031-04-08T12:00:00Z");

test("a week of 400 deliveries a day gives 50 per owner response and counts all seven days", async (t) => {
  const store = await madeUp("some", now, "UTC");
  const days = await store.days("2031-04-01", "2031-04-08");
  const outside = days[0];
  assert.ok(outside);
  outside.feed = [
    { on: "SessionStart", at: outside.day + "T01:00:00.000Z", ids: ["d0"], named: [] },
  ];
  for (const day of days.slice(1)) {
    day.feed = Array.from({ length: 400 }, (_, i) => ({
      on: "SessionStart",
      session: "boat",
      at: day.day + "T01:00:00.000Z",
      ids: ["d8", "m8", ...(i % 2 ? ["d1"] : [])],
      named: i % 4 ? [] : ["d8"],
    }));
    day.told = day.feed.map(({ at, session, ids }) => ({
      at,
      session,
      by: "hook",
      messages: ["m8"],
      decisions: ids.filter((id) => id !== "m8"),
      characters: 200,
    }));
  }
  const data = createPageData({ ...store, days: async () => days, now: () => now });
  const page = createPage({
    data: () => data,
    files: await readPageFiles(),
    identify: async () => ({ owner: true }),
  });
  const get = async (query = ""): Promise<Feed> => {
    const reply = await page(new Request("https://memory.example/page/feed" + query));
    assert.equal(reply.status, 200);
    return (await reply.json()) as Feed;
  };
  const trouble = () =>
    Promise.all(
      ["activity?show=highlights", "overview"].map(async (path) => {
        const response = await page(new Request("https://memory.example/page/" + path));
        assert.equal(response.status, 200);
        return response.json();
      }),
    );
  // Exercise both routes before timing them. Node loads the Fetch API on first use.
  // Report timings without a wall-clock assertion on a shared host.
  const first = await get();
  await trouble();
  async function median(open: () => Promise<unknown>) {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await open();
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[2]?.toFixed(1);
  }
  t.diagnostic(
    `Median owner handler time over 2,800 deliveries: Feed ${first.entries.length} entries in ${await median(get)} ms, Trouble two responses in ${await median(trouble)} ms`,
  );

  assert.equal(first.entries.length, 50);
  assert.deepEqual(first.counts, { told: 1000, named: 100, out: 0, search: 0 });
  assert.deepEqual(
    first.most.map(({ id, told, named }) => [id, told, named]),
    [
      ["d8", 2800, 700],
      ["d1", 1400, 0],
    ],
  );
  const second = await get("?before=" + first.next);
  assert.equal(second.entries.length, 50);
  assert.equal(new Set([...first.entries, ...second.entries].map((e) => e.id)).size, 100);
  assert.equal((await get("?only=out")).entries.length, 0);
  assert.equal(
    (await get("?only=named")).entries.every((e) => e.given[0]?.named),
    true,
  );
});

test("empty tool batches disappear and only the matching delivery gets a citation", async () => {
  const store = await madeUp("some", now, "UTC");
  const told = {
    source: "hook",
    kind: "told",
    session: "boat",
    on: "UserPromptSubmit",
    left: 0,
    characters: 2,
    messages: [],
    omitted: [{ kind: "decision", id: "d1", reason: "relevance" }],
  };
  const search = {
    kind: "searched",
    session: "boat",
    source: "server",
    characters: 4,
    hits: ["d1", "d8"],
  };
  const events = [
    { ...told, on: "PostToolBatch" },
    told,
    { ...told, omitted: [], messages: ["m8"] },
    search,
    { ...search, call: "find", scores: [0, 0.73] },
    {
      kind: "served",
      source: "server",
      session: "boat",
      call: "find",
      tool: "search_memory",
      decisions: ["d8"],
      others: [],
      characters: 20,
      ms: 75,
    },
    { kind: "cited", source: "feeder", session: "boat", message: "m8" },
    { kind: "cited", source: "feeder", session: "boat", decision: "d8", call: "find" },
  ].map((e, i) => Event.parse({ ...e, v: 1, at: "2031-04-08T01:00:0" + i + ".000Z" }));
  const day = summarizer({ events, damaged: [] }, await store.record.items(), "UTC")("2031-04-08");
  const data = createPageData({ ...store, days: async () => [day], now: () => now });
  const { counts, entries } = await data.feed({});
  assert.deepEqual(counts, { told: 5, named: 2, out: 1, search: 2 });
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries[0]?.given.map((g) => [g.id, g.score, g.named]),
    [
      ["d8", 0.73, true],
      ["d1", 0, false],
    ],
  );
  assert.equal(entries[0]?.ms, 75);
  assert.equal(entries[1]?.given[0]?.score, undefined);
  assert.equal(entries[2]?.given[0]?.named, true);
  assert.equal(entries[3]?.given.length, 0);
  assert.equal(entries[3]?.omitted[0]?.reason, "relevance");
});

test("owner additions open as decisions and weekly totals follow later readings", async () => {
  const store = await madeUp("none", now, "UTC");
  const day = summarizer({ events: [], damaged: [] }, [], "UTC")("2031-04-08");
  const data = createPageData({ ...store, days: async () => [day], now: () => now });
  await data.add({ id: "pier", text: "Use the west pier.", applies: "everywhere" });
  const message = "m-paint";
  const first = message + "-first-d1";
  const current = message + "-d1";
  for (const item of [
    ...said("paint", 1).slice(0, 1),
    ...readingOf(message, ["Paint it blue."], true),
  ])
    await store.record.add(item);
  for (const item of readingOf(message, ["Paint it blue."]))
    await store.record.add(item.kind === "decision" ? { ...item, was: [first] } : item);
  day.feed = [first, current, "pier"].map((id) => ({
    at: now.toISOString(),
    on: "SessionStart",
    ids: [id],
    named: id === first ? [first] : [],
  }));
  const { entries, decisions, most } = await data.feed({});
  assert.equal(entries[0]?.given[0]?.text, "Use the west pier.");
  assert.equal(decisions.pier?.id, "pier");
  assert.equal(decisions[first]?.id, current);
  assert.deepEqual(
    most.map(({ id, told, named }) => [id, told, named]),
    [
      [current, 2, 1],
      ["pier", 1, 0],
    ],
  );
});

test("a hook without deliveries bounds the next prompt even across midnight", async () => {
  const store = await madeUp("none", now, "UTC");
  for (const item of said("paint", 7, {}, { text: "Choose paint." })) await store.record.add(item);
  const events = [
    {
      kind: "told",
      on: "UserPromptSubmit",
      messages: [],
      decisions: ["paint"],
      characters: 4,
      left: 0,
      at: "2031-04-07T09:00:01.000Z",
    },
    { kind: "health", at: "2031-04-07T09:00:01.000Z" },
    {
      kind: "told",
      on: "UserPromptSubmit",
      messages: [],
      decisions: ["paint"],
      characters: 4,
      left: 0,
      at: "2031-04-08T01:00:00.000Z",
    },
  ].map((e) => Event.parse({ ...e, source: "hook", session: "a", v: 1 }));
  const summary = summarizer({ events, damaged: [] }, await store.record.items(), "UTC");
  const data = createPageData({
    ...store,
    days: async () => ["2031-04-07", "2031-04-08"].map((date) => summary(date)),
    now: () => now,
  });
  assert.deepEqual(
    (await data.feed({})).entries.map((e) => e.prompt),
    [undefined, "Choose paint."],
  );
});

test("silent hook omissions appear in Feed alone", () => {
  const event = Event.parse({
    v: 1,
    kind: "told",
    source: "hook",
    session: "boat",
    on: "UserPromptSubmit",
    messages: [],
    decisions: [],
    omitted: [{ id: "paint", kind: "decision", reason: "space" }],
    left: 0,
    characters: 0,
    at: now.toISOString(),
  });
  const day = summarizer({ events: [event], damaged: [] }, [], "UTC")("2031-04-08");
  assert.equal(day.feed?.length, 1);
  assert.deepEqual(day.told, []);
  // A hook can deliver text without listing any item ids.
  const text = Event.parse({ ...event, characters: 1, omitted: [] });
  const earlier = summarizer({ events: [text], damaged: [] }, [], "UTC")("2031-04-08");
  assert.deepEqual(
    earlier.told.map((one) => one.characters),
    [1],
  );
});

test("Activity hides withdrawn script prompts and delivered words", async () => {
  const store = await madeUp("none", now, "UTC");
  for (const item of said("check", 7, {}, { text: "Check the orchard gates." }))
    await store.record.add(item);
  for (const item of readingOf("m-check"))
    if (item.kind === "reading") await store.record.add({ ...item, by: "not-mine" });
  const day = summarizer(
    { events: [], damaged: [] },
    await store.record.items(),
    "UTC",
  )("2031-04-07");
  const days = [day];
  day.feed = [
    {
      on: "UserPromptSubmit",
      at: "2031-04-07T09:00:01.000Z",
      session: "a",
      ids: ["m-check"],
      named: [],
    },
  ];
  const data = createPageData({ ...store, days: async () => days, now: () => now });
  const [entry] = (await data.feed({})).entries;
  assert.ok(entry);
  assert.equal(entry.prompt, undefined);
  assert.deepEqual(
    entry.given.map((one) => one.text),
    ["No longer available"],
  );
});

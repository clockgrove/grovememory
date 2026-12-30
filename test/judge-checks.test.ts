import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeSessions, judgeVersion } from "../src/acted.ts";
import { summarizer } from "../src/daily.ts";
import { digestOf } from "../src/digest.ts";
import type { Models } from "../src/models.ts";
import { madeUp } from "../src/page-made-up.ts";
import { createPageData } from "../src/page-data.ts";
import { judgeChecks } from "../src/judge-checks.ts";
import { day, said } from "./helpers/items.ts";
import { example } from "./helpers/judge-checks.ts";

test("entry 1 balanced random draws include never and survive refresh", async (t) => {
  const { read, advance } = await example(t, 6);
  const seen = new Set<string>();
  for (let n = 0; n < 16; n++) {
    const { cards } = await read();
    assert.equal(cards.length, 2);
    assert.deepEqual((await read()).cards, cards);
    const work = cards.map((c) => c.work);
    assert.equal(
      work.filter((w) => ["Painted panel 1.", "Painted panel 5."].includes(w)).length,
      1,
    );
    for (const w of work) seen.add(w);
    advance();
  }
  assert.ok(seen.has("Painted panel 3."));
  assert.ok(seen.size > 2);
});

test("entry 2 only opaque ids, decision and blind work reach cards", async (t) => {
  const { read } = await example(t);
  const { cards } = await read();
  assert.deepEqual(
    cards
      .map(({ id, ...card }) => {
        assert.match(id, /^[a-f0-9]{64}$/);
        return card;
      })
      .sort((a, b) => a.work.localeCompare(b.work)),
    [0, 1].map((n) => ({ decision: "Paint the door green.", work: "Painted panel " + n + "." })),
  );
});

test("entry 3 skip uses a slot, undo restores it and the digest is unchanged", async (t) => {
  const { store, data, read, advance } = await example(t, 6);
  const digest = () => digestOf(store, "/", day(2).slice(0, 10));
  assert.equal(
    await digest(),
    await digestOf({ ...store, checks: undefined }, "/", day(2).slice(0, 10)),
  );
  const first = (await read()).cards[0]!;
  await data.check({ id: first.id, choice: "skip" });
  assert.equal((await read()).cards.length, 1);
  await data.uncheck(first);
  const cards = (await read()).cards;
  assert.equal(cards[0]?.work, first.work);
  for (const card of cards) assert.ok(await data.check({ id: card.id, choice: "skip" }));
  assert.equal((await read()).cards.length, 0);
  advance();
  assert.equal((await read()).cards.length, 2);
});

test("entry 4 the owner's correction is an automatic No without a card", async (t) => {
  const { store, items, usage } = await example(t, 0);
  const all = [
    ...items,
    ...said(
      "fix",
      3,
      { text: "No, the door should have been green." },
      { session: "shop-blue" },
    ).slice(0, 1),
    {
      id: "extract-work",
      kind: "extract" as const,
      session: "shop-blue",
      saidAt: day(2),
      receivedAt: day(2),
      until: day(2),
      text: "Painted it blue.",
      decisions: ["rule123"],
      messages: [],
    },
  ];
  for (const { receivedAt: _, ...item } of all)
    if (item.kind === "extract") await store.record.add(item);
  await usage.add({
    kind: "told",
    at: day(1),
    session: "shop-blue",
    on: "SessionStart",
    messages: [],
    decisions: ["rule123"],
    characters: 1,
    left: 0,
  });
  const models = {
    answer: async (_model, { prompt, schema }) => {
      assert.equal(JSON.parse(prompt).following, "No, the door should have been green.");
      return schema.parse({
        answers: [
          {
            number: 1,
            answer: "by",
            validity: "holds",
            changed: true,
            corrected: true,
            loss: false,
            quotes: [],
          },
        ],
      });
    },
  } as Models;
  await judgeSessions(usage, all, models, { now: day(4) });
  const daily = summarizer(await usage.events(), all, "UTC")(day(2).slice(0, 10));
  assert.equal(daily.moments?.[0]?.corrected, true);
  assert.equal(daily.moments?.[0]?.against, false);
  assert.ok((await usage.events()).events.some((e) => e.kind === "acted" && e.wording === "s5"));
  assert.equal(daily.ignored.count, 1);
  assert.deepEqual(
    (await judgeChecks(store.checks, all, store.record, [daily], daily.day, day(3))).checks.cards,
    [],
  );
});

test("entry 5 twenty of 24, then twelve fresh after a model or wording change", async (t) => {
  const { store, items, votes } = await example(t, 2);
  const [summary] = await store.days();
  const moments = summary!.moments!;
  const one = votes[0]!;
  const original = judgeVersion({ one });
  const changed = { ...one, model: "paint/new" };
  const newModel = judgeVersion({ one: changed });
  const differentQuestion = judgeVersion({ one: { ...changed, wording: "s2" } });
  assert.equal(original, summary!.judge);
  assert.notEqual(original, newModel);
  assert.notEqual(newModel, differentQuestion);
  let version = original;
  let when = Date.parse(day(3));
  async function draw() {
    const at = new Date(when).toISOString();
    return judgeChecks(store.checks, items, store.record, [summary!], at.slice(0, 10), at);
  }
  async function next(n: number, agree = true) {
    const extract = "work-" + n;
    await store.record.add({
      kind: "extract",
      id: extract,
      session: "shop",
      saidAt: day(2),
      until: day(2),
      text: "Painted panel.",
      decisions: [],
      messages: [],
    });
    summary!.judge = version;
    moments.splice(0, moments.length, { ...moments[0]!, extract, version, against: false });
    const state = await draw();
    assert.equal(state.checks.cards.length, 1);
    assert.ok(await state.answer(state.checks.cards[0]!.id, agree ? "yes" : "immaterial"));
    when += 7 * 86400000;
    return (await draw()).checks.agreement;
  }
  for (let n = 0; n < 24; n++) assert.equal(await next(n, n >= 5), undefined);
  assert.equal(await next(24), 83);
  for (const panel of [newModel, differentQuestion]) {
    version = panel;
    summary!.judge = version;
    assert.equal((await draw()).checks.agreement, undefined);
    for (let i = 0; i < 12; i++) assert.equal(await next(when), i === 11 ? 100 : undefined);
  }
  moments.push(
    { ...moments[0]!, extract: "extract-0", against: true },
    { ...moments[0]!, extract: "extract-1" },
  );
  const single = await draw();
  assert.equal(single.checks.cards.length, 1);
  assert.ok(await single.answer(single.checks.cards[0]!.id, "skip"));
  assert.equal((await draw()).checks.cards.length, 0);
  when += 7 * 86400000;
  const other = await draw();
  assert.equal(other.checks.cards.length, 1);
  assert.notEqual(other.checks.cards[0]?.work, single.checks.cards[0]?.work);
  moments.push({ ...moments[0]!, extract: "correction", against: false, corrected: true });
  assert.equal((await draw()).checks.agreement, 96);
});

test("entry 6 idempotent events and undo stay outside the session record", async (t) => {
  const { store, data, read } = await example(t);
  const before = await store.record.items();
  const { id } = (await read()).cards[0]!;
  const answer = { id, choice: "no" as const };
  assert.deepEqual(await data.check(answer), { id });
  assert.deepEqual(await createPageData(store).check(answer), { id });
  assert.equal((await read()).cards.length, 1);
  await data.uncheck({ id });
  await data.uncheck({ id });
  const paths = await store.checks.list("checks");
  assert.equal(paths.length, 2);
  const events = await Promise.all(
    paths.map(async (path) => JSON.parse((await store.checks.read(path))!)),
  );
  assert.deepEqual(events.map((e) => e.id).sort(), [id, id + "-undone"]);
  assert.doesNotMatch(JSON.stringify(events), /door|Painted/);
  assert.deepEqual(await store.record.items(), before);
});

test("entry 1 unrelated work stays out even when validity is never", async (t) => {
  const { votes, read, store } = await example(t, 1);
  for (const vote of votes) {
    vote.answer = "unrelated";
    vote.validity = "never";
  }
  assert.deepEqual((await read()).cards, []);
  for (const vote of votes) vote.corrected = true;
  assert.equal((await store.days())[0]?.moments?.[0]?.corrected, true);
  assert.deepEqual((await read()).cards, []);
});

test("entry 2 short decision citations cannot reveal delivery", async (t) => {
  const { store, items } = await example(t, 1);
  const [summary] = await store.days();
  items.push(...said("claude-4ef7407a-decision123", 1), ...said("claude-4ef7512b-decision456", 1));
  const extract = await store.record.get("extract-0");
  assert.ok(extract?.kind === "extract");
  const { receivedAt: _, ...work } = extract;
  await store.record.add({
    ...work,
    id: "short-work",
    text: "Following claude-4ef7407a-, I painted the door green.\n\nPainted panel.",
  });
  summary!.moments![0]!.extract = "short-work";
  const { checks } = await judgeChecks(
    store.checks,
    items,
    store.record,
    [summary!],
    summary!.day,
    day(3),
  );
  assert.deepEqual(
    checks.cards.map((c) => c.work),
    ["Painted panel."],
  );
});

test("entry 3 issued draws survive new settled moments and a page restart", async (t) => {
  const { store, votes, read } = await example(t, 16);
  const later = votes.splice(4);
  const { cards } = await read();
  assert.equal(cards.length, 2);
  votes.push(...later);
  const page = createPageData(store);
  assert.deepEqual((await page.overview({ range: "7d" })).checks!.cards, cards);
  for (const { id } of cards) assert.deepEqual(await page.check({ id, choice: "yes" }), { id });
  assert.deepEqual((await read()).cards, []);
});

test("entry 5 unreliable judge withholds published Helps points and full total", async (t) => {
  const { store } = await example(t);
  const full = await madeUp("score", store.now(), "UTC");
  const overview = (checks?: typeof store.checks) =>
    createPageData({ ...full, now: store.now, checks }).overview({ range: "7d" });
  const original = await overview();
  assert.equal(original.score?.outOf, 100);
  const { score, segments } = await overview(store.checks);
  assert.equal(segments.helps.points, null);
  assert.equal(score?.parts.helps.share, null);
  assert.deepEqual(score?.examples.helps, []);
  assert.equal(score?.outOf, 60);
  assert.equal(score?.value, 49);
  assert.equal(score?.range, null);
  assert.equal(score?.band, null);
  assert.equal(
    score?.lines.flat().some((p) => p.outOf === 100),
    false,
  );
});

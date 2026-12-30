import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drawsFor } from "../src/comparison.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { simulate } from "../scripts/benefit.ts";
import { benefitOf, chanceFor, looks, statistic } from "../src/benefit.ts";
import { score } from "../src/score.ts";
import type { Event } from "../src/usage.ts";
import { events, when } from "./helpers/comparison.ts";
const measure = (all: Event[], week = 4) => benefitOf(all, [], when(week), "UTC");
test("the score receives the 26 week fraction of preventable slips", () => {
  const result = score(events(), [], { at: when(26), zone: "UTC" });
  assert.equal(result.parts.helps.points, 20);
  assert.equal(measure(events(), 28).report.share, null);
  assert.equal(measure(events().slice(3)).report.share, null);
  assert.equal(measure(events().slice(0, -3)).report.share, null);
  assert.equal(measure(events(17, 12)).report.share, 0);
  assert.equal(measure(events(18, 40)).report.hardly, true);
  assert.equal(measure(events(18, 40)).report.share, null);
});
test("shadow groups both heard the decisions, with weekly volume and balance", () => {
  assert.partialDeepStrictEqual(measure(events(10, 20, false)).report, {
    weekly: 15,
    balanced: true,
    share: null,
    active: false,
  });
  assert.equal(measure(events(0, 40, false)).report.balanced, false);
  assert.equal(chanceFor(20), 0.25);
  assert.equal(chanceFor(20, 1), 0.05);
});
test("either loss or a broken restriction stops the comparison", () => {
  const all = events(0);
  const vote = all[1]!;
  assert.ok(vote.kind === "assessment");
  vote.loss = true;
  assert.equal(measure(all).report.reason, "The memory caused a loss");
  delete vote.loss;
  const first = all[0]!;
  assert.ok(first.kind === "told");
  Object.assign(first.draws![0]!, {
    reason: "holdsBack",
    eligible: false,
    chance: 0,
    holdBack: false,
  });
  assert.equal(measure(all).report.reason, "A session broke a restriction");
});
test("only scheduled looks establish benefit and shared clusters cannot supply independent evidence", () => {
  assert.deepEqual(looks, [
    [4, 3.47],
    [8, 2.45],
    [12, 2],
  ]);
  assert.equal(measure(events(0, 40), 3).benefit, "unknown");
  assert.equal(measure(events(0, 40), 12).shownOn, when(4).slice(0, 10));
  const rows = Array.from({ length: 60 }, (_, i) => ({
    session: String(i),
    decision: String(i),
    held: i < 20,
    good: i >= 20,
  }));
  for (const key of ["session", "decision"])
    assert.equal(statistic(rows.map((r) => ({ ...r, [key]: "same" }))), 0);
  assert.ok(simulate(1000) <= 0.03);
});

test("the hook fixes the chance per month, records it per pair and stops on a loss", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "comparison-"));
  t.after(() => rm(dir, { recursive: true }));
  await mkdir(join(dir, "comparison"));
  await writeFile(join(dir, "comparison/on"), when(0));
  const usage = new Usage(new LocalFolder(dir), "feeder");
  const draw = async (id: string, week: number) => {
    const { draws } = await drawsFor(
      dir,
      usage,
      "test",
      [id],
      {
        facts: new Map([[id, { message: "m" + id, lowStakes: true, origins: [], changes: [] }]]),
        previous: new Set(),
        copyOf: {},
      },
      {},
      when(week),
    );
    return draws[0]!;
  };
  const first = await draw("first", 0);
  assert.equal(first.chance, 0.5);
  await usage.addNew(events(10, 20, false));
  assert.equal((await draw("second", 2)).chance, 0.5);
  const feb = await draw("third", 4.5);
  assert.equal(feb.chance, 1 / 3);
  assert.equal(first.chance, 0.5);
  await usage.add({
    kind: "assessment",
    wording: "s4",
    role: "one",
    loss: true,
    subject: "other",
    session: "s",
    extract: "work",
    answer: "against",
    model: "maker/test",
    validity: "holds",
    at: when(4.6),
  });
  assert.equal((await draw("fourth", 4.7)).chance, 0);
});

test("a damaged historical log does not silently stop a run", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "history-"));
  t.after(() => rm(dir, { recursive: true }));
  await mkdir(join(dir, "comparison"));
  await writeFile(join(dir, "comparison/on"), when(0));
  const usage = new Usage(new LocalFolder(dir), "feeder");
  await usage.storage.append("events/2030-12-01/feeder.ndjson", '{"at":\n');
  const { draws } = await drawsFor(
    dir,
    usage,
    "test",
    ["green"],
    {
      facts: new Map([["green", { message: "leaf", lowStakes: true, origins: [], changes: [] }]]),
      previous: new Set(),
      copyOf: {},
    },
    {},
    when(1),
  );
  assert.equal(draws[0]?.chance, 0.5);
});

test("a safety stop alone is not evidence of statistical harm", () => {
  const all = events();
  const vote = all[1]!;
  assert.ok(vote.kind === "assessment");
  vote.loss = true;
  const result = measure(all);
  assert.equal(result.report.reason, "The memory caused a loss");
  assert.equal(result.benefit, "unknown");
  assert.notEqual(score(all, [], { at: when(4), zone: "UTC" }).limit?.reason, "hurt");
});

test("early disclosures leave the held group and a global stop closes both groups", () => {
  const all = events();
  const first = all[0]!;
  assert.ok(first.kind === "told");
  const release = { ...first, draws: [], decisions: ["d0"], at: when(0.5) };
  assert.equal(measure([...all, release]).report.held, 19);
  assert.equal(measure([...all, { ...release, at: when(2) }]).report.held, 20);
  assert.equal(measure([...all, { ...release, session: "other" }]).report.held, 20);
  const off = measure([...all, { ...release, comparisonOff: true }]);
  assert.deepEqual([off.report.held, off.report.told], [0, 0]);
  const vote = all[1]!;
  assert.ok(vote.kind === "assessment");
  const stopped = measure([
    ...all,
    { ...vote, extract: "loss", subject: "other", loss: true, at: when(0.5) },
  ]);
  assert.deepEqual([stopped.report.held, stopped.report.told], [0, 0]);
});

test("daily score with draws is cached until a run or safety status changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daily-"));
  t.after(() => rm(dir, { recursive: true }));
  const storage = new LocalFolder(dir);
  const { publishScore } = await import("../src/score-history.ts");
  const publish = (all: Event[], n: number) =>
    publishScore(storage, all, [], "UTC", when(4 + n / 100), undefined);
  const first = await publish(events(10, 20, false).slice(3), 0);
  const second = await publish(events(10, 20, false), 1);
  assert.equal(first.comparison?.held, 19);
  assert.equal(second.comparison?.held, 19);
  const all = events();
  assert.equal((await publish(all, 2)).comparison?.active, true);
  const vote = all[1]!;
  assert.ok(vote.kind === "assessment");
  vote.loss = true;
  assert.equal((await publish(all, 3)).comparison?.reason, "The memory caused a loss");
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decisionId } from "../src/answers.ts";
import { writeDecisions } from "../src/decide.ts";
import { hitsFrom } from "../src/hits.ts";
import { readingsOf } from "../src/readings.ts";
import type { Models } from "../src/models.ts";
import { openRecord, openRedactor } from "../src/open.ts";
import { readersOf, WORDING } from "../src/read-message.ts";
import { reread } from "../src/reread.ts";
import { isListed, standings } from "../src/view.ts";
import { day, does, late, readingOf, said, shown, tap } from "./helpers/items.ts";
import { type Script, scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

function matching(models: Models, same: (first: string, second: string) => boolean): Models {
  return {
    ...models,
    async answer(model, ask) {
      const { claims } = JSON.parse(ask.prompt);
      if (!claims?.[0]?.second) return models.answer(model, ask);
      const answers = claims.map(
        ({ claim, first, second }: { claim: number; first: string; second: string }) => ({
          claim,
          why: "Same choice.",
          answer: same(first, second) ? "yes" : "no",
        }),
      );
      return ask.schema.parse({ answers });
    },
  };
}

test("a priced manual reading replaces a mistake at all times and keeps checked links and taps", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "reread-"));
  t.after(() => rm(folder, { recursive: true }));
  const open = () => openRecord({ GROVEMEMORY_DIR: folder }, testRedactor());
  const record = open();
  const words = "Use oak for the door and brass for the latch.";
  const add = (id: string, n: number, text: string) =>
    record.add({ id, kind: "message", session: "a", text, saidAt: day(n) });
  await add("m1", 1, "Use pine for the door.");
  await add("m2", 2, words);
  const initial = scripted({
    writes: {
      "Use pine for the door.": [{ sentence: "Pine door." }],
      [words]: [
        { sentence: "Oak door.", does: [["replaces", "Pine door."]] },
        { sentence: "Steel latch." },
      ],
      "Use ash instead.": [{ sentence: "Ash door.", does: [["replaces", "Oak door."]] }],
    },
  });
  await writeDecisions(record, search, initial.models);
  await add("m3", 3, "Use ash instead.");
  // The ordinary second reading also counts in the chain of old ids.
  await writeDecisions(record, search, initial.models);
  const old = await record.get("m2-r");
  assert.ok(old?.kind === "reading");
  const link = old.decisions[0]?.does[0];
  assert.equal(link?.to, "m1-d1");
  assert.equal(link?.checked[0]?.answer, "yes");
  const first = "m2-first-d1";
  for (const { receivedAt: _, ...one } of [
    tap(first, "still true", 2),
    shown(first, "3", "open", "yes"),
  ])
    await record.add(one);
  await add("unread", 4, "Wait.");
  const { writer } = readersOf();
  await record.add({
    id: "cost",
    kind: "spending",
    step: "decisions",
    did: 2,
    seconds: 1,
    text: "",
    saidAt: late.saidAt,
    models: [{ model: writer, calls: 2, characters: 20, usd: 0.12 }],
  });
  await record.finishChanges();
  // Preview from the command line with neither provider keys nor a search index.
  const other = "another/writer";
  const previewOnly = execFileSync(process.execPath, ["src/reread.ts", "m3", "m1", "m3"], {
    encoding: "utf8",
    env: { GROVEMEMORY_DIR: folder, GROVEMEMORY_WRITER: other },
  });
  const priced = JSON.parse(previewOnly);
  assert.deepEqual(priced.messages, ["m1", "m3"]);
  assert.equal(priced.writer, other);
  assert.equal(priced.estimatedUsd, null);
  assert.equal(priced.pastCostUsd, 0.12);
  const output: object[] = [];
  const preview = { messages: ["m2"], writer, wording: WORDING, estimatedUsd: 0.06 };
  const next = scripted({
    writes: { [words]: [{ sentence: "Brass latch." }, { sentence: "The door is oak." }] },
  });
  let opened = 0;
  // Only the hosted answers and nearest-neighbour search are scripted.
  const models = matching(
    next.models,
    (first, second) => (first === "Oak door." && second === "The door is oak.") || first === second,
  );
  const run = (...args: string[]) =>
    reread(
      args,
      record,
      (data) => output.push(data),
      async () => {
        if (!opened++) assert.deepEqual(output.at(-1), preview);
        return models;
      },
      async () => search,
    );
  const before = await record.items();
  await assert.rejects(run("--apply"), /at least one/);
  for (const invalid of ["unread", "m2-d1", "absent"])
    await assert.rejects(run("--apply", "m2", invalid), /already-read/);
  await run("m2", "m2");
  assert.deepEqual(output, [preview]);
  assert.equal(opened, 0);
  assert.deepEqual(await record.items(), before);

  for (let n = 1; n <= 2; n++) {
    await run("--apply", "m2", "m2");
    const items = (await open().items()).reverse();
    assert.deepEqual(await record.get("m2-r"), old);
    assert.equal(items.filter((one) => one.kind === "reading" && one.replaces).length, n);
    assert.equal(next.asked.filter((one) => one.what === "write").length, n);
    const current = decisionId(items, first);
    assert.notEqual(current, first);
    assert.equal(decisionId(items, "m2-d1"), current);
    assert.equal(readingsOf(items).nowOf("m2-d2"), undefined);
    assert.equal(hitsFrom(items).has("m2-d2"), false);
    const listed = (at?: string) =>
      [...standings(items, { at }).values()]
        .filter(isListed)
        .map((one) => one.decision.text)
        .sort();
    assert.deepEqual(listed(day(1)), ["Pine door."]);
    assert.deepEqual(listed(day(2)), ["Brass latch.", "The door is oak."]);
    assert.deepEqual(listed(), ["Ash door.", "Brass latch."]);
    const oak = standings(items).get(current);
    assert.deepEqual(oak?.decision.does, [link]);
    assert.equal(oak?.correction?.says, "still true");
    assert.equal(oak?.state, "replaced");
    assert.equal(oak?.by?.does[0]?.to, current);
    assert.equal(oak?.by?.does[0]?.checked[0]?.answer, "yes");
    assert.deepEqual(
      readingsOf(items).items.find((one) => one.kind === "evidence")?.shows[0]?.checked,
      does("ends", first, "yes").does[0]?.checked,
    );
  }

  // A feeder may still be finishing its second reading when the owner replaces the first.
  await reread(
    ["--apply", "m3"],
    record,
    () => {},
    async () => initial.models,
    async () => search,
  );
  const manual = await record.items();
  const ash = decisionId(manual, "m3-first-d1");
  assert.notEqual(ash, "m3-first-d1");
  assert.equal(decisionId(manual, "m3"), ash); // it begins both ids
  const delayed = readingOf("m3", ["Ash door."]).map((one) =>
    one.kind === "decision" ? { ...one, saidAt: day(3), was: ["m3-first-d1"] } : one,
  );
  for (const copy of [
    [...manual, ...delayed],
    [...delayed, ...manual],
  ]) {
    assert.equal(decisionId(copy, "m3-first-d1"), ash);
    assert.equal(standings(copy).has("m3-d1"), false);
  }

  // An empty answer retires the whole chain and leaves the unread message alone.
  const empty = scripted({ writes: {} });
  await reread(
    ["--apply", "m3"],
    record,
    () => {},
    async () => empty.models,
    async () => search,
  );
  const items = await open().items();
  assert.equal(readingsOf(items).nowOf("m3-first-d1"), undefined);
  assert.equal(standings(items).get(decisionId(items, first))?.state, "holds");
  assert.equal(
    items.some((one) => one.kind === "reading" && one.message === "unread"),
    false,
  );
});

test("rereading both ends of a link keeps the original check", async (t) => {
  for (const [together, how] of [
    [false, "replaces"],
    [true, "replaces"],
    [false, "again"],
    [true, "again"],
  ] as const) {
    const where = together ? "one message" : "two messages";
    await t.test(`${where}, writer says ${how}`, async (t) => {
      const folder = await mkdtemp(join(tmpdir(), "reread-"));
      t.after(() => rm(folder, { recursive: true }));
      const record = openRecord({ GROVEMEMORY_DIR: folder }, testRedactor());
      const pine = { sentence: "Pine door." };
      const oak = {
        sentence: "Oak door.",
        does: [["replaces", pine.sentence] as [string, string]],
      };
      const writes: Script["writes"] = together
        ? { "Use pine. Actually, use oak.": [pine, oak] }
        : { "Use pine.": [pine], "Use oak instead.": [oak] };
      const ids: string[] = [];
      for (const [n, text] of Object.keys(writes).entries()) {
        const id = `m${n + 1}`;
        ids.push(id);
        await record.add({ kind: "message", id, session: "a", saidAt: day(n + 1), text });
      }
      await writeDecisions(record, search, scripted({ writes }).models);
      const { checker, third } = readersOf();
      oak.does = [[how, pine.sentence]];
      const next = scripted({ writes, answers: { [checker]: "no", [third]: "no" } });
      const models = matching(next.models, (first, second) => first === second);
      await reread(
        ["--apply", ...ids],
        record,
        () => {},
        async () => models,
        async () => search,
      );
      const items = await record.items();
      const listed = [...standings(items).values()].filter(isListed);
      assert.deepEqual(
        listed.map(({ decision }) => decision.text),
        [oak.sentence],
      );
      assert.deepEqual(
        listed[0]?.decision.does.map(({ to, how, checked }) => [to, how, checked[0]?.answer]),
        [[decisionId(items, together ? "m1-first-d1" : "m1-d1"), "replaces", "yes"]],
      );
    });
  }
});

test("a manual reading of a live message keeps its matches when history catches up late", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "reread-"));
  t.after(() => rm(folder, { recursive: true }));
  const record = openRecord({ GROVEMEMORY_DIR: folder }, testRedactor());
  const text = "Use pine.";
  await record.add({ kind: "message", id: "m1", session: "a", saidAt: day(1), text, live: true });
  const models = matching(
    scripted({ writes: { [text]: [{ sentence: "Pine door." }] } }).models,
    (first, second) => first === second,
  );
  await writeDecisions(record, search, models, { feeder: { savingHistory: true } });
  const live = "m1-first-live-d1";
  assert.ok(await record.get(live));
  await writeDecisions(record, search, models, { selected: ["m1"] });
  const manual = await record.items();
  const current = decisionId(manual, live);
  assert.notEqual(current, live);
  const delayed = readingOf("m1", ["Pine door."], true).map((one) =>
    one.kind === "decision" ? { ...one, was: [live] } : one,
  );
  for (const copy of [
    [...manual, ...delayed],
    [...delayed, ...manual],
  ]) {
    assert.equal(readingsOf(copy).nowOf(live), current);
    assert.equal(standings(copy).has("m1-first-d1"), false);
    const oak = said("oak", 2, { text: "Oak door.", ...does("replaces", "m1-first-d1", "yes") });
    const listed = [...standings([...copy, ...oak]).values()].filter(isListed);
    assert.deepEqual(
      listed.map(({ decision }) => decision.id),
      ["oak"],
    );
    assert.equal(listed[0]?.decision.does[0]?.to, current);
  }
});

test("rereading can correct unchecked and rejected relationships", async (t) => {
  for (const [before, after] of [
    ["again", "replaces"],
    ["replaces", "narrows"],
  ] as const) {
    await t.test(before, async (t) => {
      const folder = await mkdtemp(join(tmpdir(), "reread-"));
      t.after(() => rm(folder, { recursive: true }));
      const record = openRecord({ GROVEMEMORY_DIR: folder }, testRedactor());
      const writes: Script["writes"] = {
        "Use pine.": [{ sentence: "Pine door." }],
        "Use oak.": [{ sentence: "Oak door.", does: [[before, "Pine door."]] }],
      };
      for (const [n, text] of Object.keys(writes).entries())
        await record.add({
          kind: "message",
          id: `m${n + 1}`,
          session: "a",
          saidAt: day(n + 1),
          text,
        });
      const { checker, third } = readersOf();
      await writeDecisions(
        record,
        search,
        scripted({ writes, answers: { [checker]: "no", [third]: "no" } }).models,
      );
      const old = await record.get("m2-first-d1");
      assert.ok(old?.kind === "decision");
      assert.equal(old.does[0]?.how, before);
      assert.equal(old.does[0]?.checked[0]?.answer, before === "again" ? undefined : "no");
      writes["Use oak."] = [{ sentence: "Oak door.", does: [[after, "Pine door."]] }];
      await writeDecisions(record, search, scripted({ writes }).models, { selected: ["m2"] });
      const listed = [...standings(await record.items()).values()].filter(isListed);
      assert.deepEqual(
        listed.map(({ decision }) => decision.text),
        ["Oak door."],
      );
      assert.equal(listed[0]?.decision.does[0]?.how, after);
      assert.equal(listed[0]?.decision.does[0]?.checked[0]?.answer, "yes");
    });
  }
});

test("reread waits for a live message to be read in time order", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "reread-"));
  t.after(() => rm(folder, { recursive: true }));
  const record = openRecord({ GROVEMEMORY_DIR: folder }, testRedactor());
  const models = scripted({
    writes: {
      "Use pine.": [{ sentence: "Pine door." }],
      "Use oak.": [{ sentence: "Oak door.", does: [["replaces", "Pine door."]] }],
    },
  }).models;
  await record.add({
    kind: "message",
    id: "m2",
    session: "a",
    saidAt: day(2),
    text: "Use oak.",
    live: true,
  });
  await writeDecisions(record, search, models, { feeder: { savingHistory: true } });
  const run = (...args: string[]) =>
    reread(
      [...args, "m2"],
      record,
      () => {},
      async () => models,
      async () => search,
    );
  await assert.rejects(run(), /time order/);
  await assert.rejects(run("--apply"), /time order/);
  await record.add({ kind: "message", id: "m1", session: "a", saidAt: day(1), text: "Use pine." });
  await writeDecisions(record, search, models, { feeder: { savingHistory: false } });
  await run("--apply");
  const listed = [...standings(await record.items()).values()].filter(isListed);
  assert.deepEqual(
    listed.map(({ decision }) => decision.text),
    ["Oak door."],
  );
});

test("reread counts name checks when saving related decisions", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "reread-"));
  t.after(() => rm(folder, { recursive: true }));
  const finder = "example/names";
  t.mock.property(process, "env", {
    GROVEMEMORY_DIR: join(folder, "record"),
    GROVEMEMORY_CONFIG_DIR: join(folder, "config"),
    GROVEMEMORY_NAME_FINDER: finder,
  });
  const text = "Use pine. Actually, use oak.";
  const { models } = scripted({
    writes: {
      [text]: [
        { sentence: "Pine door." },
        { sentence: "Oak door.", does: [["replaces", "Pine door."]] },
      ],
    },
  });
  const record = openRecord(process.env, openRedactor(process.env, models));
  await record.add({ kind: "message", id: "m1", session: "a", saidAt: day(1), text });
  await writeDecisions(record, search, scripted({ writes: {} }).models);
  const output: object[] = [];
  await reread(
    ["--apply", "m1"],
    undefined,
    (data) => output.push(data),
    async (_, __, spent) => ({
      ...models,
      answer(model, ask) {
        if (model === finder) spent?.(model, 0.01);
        return models.answer(model, ask);
      },
    }),
    async () => search,
  );
  const spending = (await record.items()).find((one) => one.kind === "spending");
  const names = spending?.models.find((one) => one.model === finder);
  assert.ok(names && names.calls > 0);
  assert.equal(names.usd, names.calls * 0.01);
  assert.partialDeepStrictEqual(output[1], { usd: names.usd });
  await reread(["m1"], undefined, (data) => output.push(data));
  assert.partialDeepStrictEqual(output[2], { estimatedUsd: names.usd });
});

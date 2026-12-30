import assert from "node:assert/strict";
import { test } from "node:test";
import { correct } from "../src/corrections.ts";
import { timeZoneOf } from "../src/days.ts";
import { writeDecisions } from "../src/decide.ts";
import { READERS } from "../src/read-message.ts";
import { dream } from "../src/dream.ts";
import { Meter } from "../src/meter.ts";
import { Progress } from "../src/failure.ts";
import type { Decision, Item } from "../src/items.ts";
import { isListed, standings } from "../src/view.ts";
import { day, late } from "./helpers/items.ts";
import { type Script, scripted, search } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";

/** What was typed, by session: a new one begins with its letter. */
const typed = (n: number, text: string, session = "a", answering?: string): Item => ({
  ...{ ...late, id: `m${n}`, kind: "message", saidAt: day(n), session, text, project: "shed" },
  ...(answering && { answering }),
});
const at = (hour: string, item: Item): Item => ({
  ...item,
  saidAt: `2031-04-01T${hour}:00:00.000Z`,
});

/** Reads the messages, and gives what is kept and what the models were asked. */
async function read(script: Script, items: Item[]) {
  const record = await recordOf(...items);
  const { models, asked } = scripted(script);
  const run = () => writeDecisions(record, search, models, { progress: new Progress() });
  await run();
  const decisions = async () =>
    (await record.items()).filter((item): item is Decision => item.kind === "decision");
  const of = (what: string) => asked.filter((one) => one.what === what);
  return { record, run, of, asked, decisions: await decisions(), again: decisions };
}

test("one message can give an order and the choice it settles, each with the exact words", async () => {
  const { decisions } = await read(
    {
      writes: {
        "ok,  build it in oak": [
          {
            sentence: "The shed door is oak.",
            words: "ok, build it in oak",
            accepted: "an oak door",
          },
          { sentence: "The shed door gets built.", lasts: "once", words: "never typed" },
        ],
      },
    },
    [typed(1, "ok,  build it in oak", "a", "Shall I make an oak door?")],
  );
  assert.deepEqual(
    decisions.map(({ text, lasts, words, accepted }) => [text, lasts, words, accepted]),
    [
      ["The shed door is oak.", "standing", "ok,  build it in oak", "an oak door"],
      // Words that nobody typed are never kept as the person's: the whole message is.
      ["The shed door gets built.", "once", "ok,  build it in oak", undefined],
    ],
  );
});

test("a message is read at once, and again with the reply, which then counts alone", async () => {
  const script: Script = {
    writes: {
      "paint it": [{ sentence: "The shed is painted.", lasts: "leaning" }],
      "no paint": [{ sentence: "Nothing is painted.", does: [["ends", "The shed is painted."]] }],
    },
  };
  const { record, run, of, decisions, again } = await read(script, [typed(1, "paint it")]);
  assert.deepEqual(
    decisions.map(({ text }) => text),
    ["The shed is painted."],
  );
  await run();
  assert.equal(of("find").length, 1); // without a reply there is nothing more to see

  // Another session goes by the first reading. What it changes is what the second reading finds.
  await record.add(typed(2, "no paint", "b"));
  await run();
  script.writes["paint it"] = [{ sentence: "The shed is painted green." }];
  await record.add(typed(3, "thanks", "a", "It is painted green."));
  await run();
  assert.equal(of("find").at(-2)?.input.reply, "It is painted green.");
  const all = standings(await record.items(), { at: day(4) });
  assert.deepEqual(
    [...all.values()].map(({ decision, state }) => [decision.text, state]),
    [
      ["The shed is painted green.", "ended"],
      ["Nothing is painted.", "holds"],
    ],
  );
  assert.equal((await again()).length, 3); // the record forgets nothing
});

test("the reply can show that nothing was decided, and a tap on the first reading counts for the second", async () => {
  const script: Script = { writes: { green: [{}], maybe: [{}] } };
  const items = [typed(1, "green"), { ...typed(1, "maybe", "b"), id: "m2" }];
  const { record, run } = await read(script, items);
  assert.deepEqual((await texts(record)).sort(), ["green", "maybe"]);
  await correct(record, { of: "m1-first-d1", says: "only once", from: "page", sampled: false });
  delete script.writes.maybe;
  await record.add({ ...typed(2, "next", "a", "Green it is."), id: "m3" });
  await record.add({ ...typed(2, "next", "b", "Then no."), id: "m4" });
  await run();
  const all = standings(await record.items());
  assert.deepEqual(
    [...all].map(([id, { state }]) => [id, state]),
    [["m1-d1", "once"]],
  );
});

test("only a message that holds something reaches the writer, and nothing is read twice", async () => {
  const { of, asked, run } = await read({ writes: { "paint it": [{}] } }, [
    typed(1, "hello"),
    typed(2, "paint it"),
  ]);
  assert.deepEqual([of("find").length, of("write").length], [2, 1]);
  assert.equal(of("write")[0]?.model, READERS.writer);
  const numbered = of("write")[0]?.input.thread.filter((one: object) => "message" in one);
  assert.deepEqual(numbered.length, 1);
  const before = asked.length;
  await run();
  assert.equal(asked.length, before);
});

test("it is written beside what stood in every session before it, and never what came later", async () => {
  const { of, decisions } = await read(
    { writes: { green: [{}], blue: [{ does: [["replaces", "green"]] }], red: [{}] } },
    [typed(1, "green", "a"), typed(2, "blue", "b"), typed(3, "red", "c")],
  );
  assert.deepEqual(
    of("write").map(({ input }) => input.earlier.map((one: { decision: string }) => one.decision)),
    [[], ["green"], ["blue"]],
  );
  assert.deepEqual(decisions.find(({ text }) => text === "blue")?.does[0]?.to, "m1-first-d1");
  // A message that arrives late is read beside what stood when it was said.
  const late = await recordOf(typed(5, "green"));
  const { models, asked } = scripted({ writes: { green: [{}], blue: [{}] } });
  await writeDecisions(late, search, models);
  await late.add(typed(1, "blue"));
  await writeDecisions(late, search, models);
  assert.deepEqual(asked.findLast(({ what }) => what === "write")?.input.earlier, []);
});

test("one message can go back on another that is read with it", async () => {
  const items = ["green", "no, blue"].map((text, n) =>
    at(`1${n}`, { ...typed(1, text), id: `m${n}` }),
  );
  const { of, decisions, record } = await read(
    { writes: { green: [{}], "no, blue": [{ does: [["replaces", "green"]] }] } },
    items,
  );
  assert.equal(of("write").length, 1);
  assert.equal(decisions[1]?.does[0]?.to, "m0-d1");
  const all = [...standings(await record.items(), { at: day(2) }).values()];
  assert.deepEqual(
    all.filter(isListed).map(({ decision }) => decision.text),
    ["no, blue"],
  );
});

test("when a sentence leaves something open, it is written again with the session's day", async () => {
  const items = ["the hinge squeaks", "fix that"].map((text, n) =>
    at(`1${n}`, { ...typed(1, text), id: `m${n}` }),
  );
  const { of, decisions } = await read(
    { writes: { "fix that": [{ missing: "what squeaks" }] } },
    items,
  );
  const time = Temporal.Instant.from("2031-04-01T10:00Z").toZonedDateTimeISO(timeZoneOf());
  assert.deepEqual(
    of("write").map(({ input }) => input.day),
    [
      undefined,
      [
        {
          person: "the hinge squeaks",
          at: time.toPlainDateTime().toString(),
          weekday: time.toLocaleString("en", { weekday: "long" }),
        },
      ],
    ],
  );
  assert.equal(decisions[0]?.missing, undefined);
});

test("another family checks only what takes something away, and a third where the two differ", async () => {
  const change = (how: string): Script => ({
    writes: { green: [{}], later: [{ does: [[how, "green"]] }] },
  });
  const items = [typed(1, "green"), typed(2, "later")];
  const checked = async (how: string, answers = {}) =>
    (await read({ ...change(how), answers }, items)).of("check").map(({ model }) => model);
  assert.deepEqual(await checked("again"), []);
  for (const how of ["narrows", "replaces", "ends"])
    assert.deepEqual(await checked(how), [READERS.checker]);
  const no = { [READERS.checker]: "no" };
  assert.deepEqual(await checked("replaces", no), [READERS.checker, READERS.third]);
  const family = (model: string) => model.split("/")[0];
  assert.notEqual(family(READERS.checker), family(READERS.writer));
});

test("a step in the work is not listed, however its sentence is put, and a hold always is", async () => {
  const steps = ["The painting is started.", "Nobody opens the shed today."];
  const { record, of } = await read(
    {
      writes: {
        "start, in oak": [{ sentence: steps[0] }, { sentence: "The shed door is oak." }],
        "not today": [{ sentence: steps[1], holdsBack: true }],
      },
      steps,
    },
    [typed(1, "start, in oak"), typed(2, "not today")],
  );
  const all = [...standings(await record.items()).values()];
  assert.deepEqual(
    all.map(({ decision, state }) => [decision.text, state]),
    [
      [steps[0], "once"],
      ["The shed door is oak.", "holds"],
      [steps[1], "holds"],
    ],
  );
  assert.deepEqual(
    of("stays").map(({ model }) => model),
    [READERS.checker],
  );
});

test("a repeat that says more is shown in place of what it repeats, and one that does not is not", async () => {
  const [first, more] = ["The alarm is off.", "The alarm is off. Ask before it goes off again."];
  const listed = async (fuller: string[]) => {
    const { record } = await read(
      {
        writes: {
          off: [{ sentence: first }],
          more: [{ sentence: more, does: [["again", first]] }],
        },
        fuller,
      },
      [typed(1, "off"), typed(2, "more")],
    );
    const all = [...standings(await record.items()).values()];
    return all.filter(isListed).map(({ decision, confirmedAt }) => [decision.text, confirmedAt]);
  };
  assert.deepEqual(await listed([more]), [[more, day(2)]]);
  assert.deepEqual(await listed([]), [[first, day(2)]]);
});

test("a project is one the record knows, and a name nobody knows is not kept", async () => {
  const { decisions } = await read(
    { writes: { a: [{ applies: ["shed", "nowhere"] }], b: [{ applies: ["nowhere"] }] } },
    [typed(1, "a"), typed(2, "b")],
  );
  assert.deepEqual(
    decisions.map(({ applies }) => applies),
    [["shed"], "unknown"],
  );
});

test("a run that stopped after a reading is finished from it, with no model", async () => {
  const { record } = await read({ writes: { green: [{}, {}] } }, [typed(1, "green")]);
  const kept = (await record.items()).filter(({ id }) => id !== "m1-first-d2");
  const next = await recordOf(...kept);
  const { models, asked } = scripted({ writes: {} });
  await writeDecisions(next, search, models);
  assert.deepEqual([asked.length, (await next.get("m1-first-d2"))?.kind], [0, "decision"]);
});

const texts = async (record: { items(): Promise<Item[]> }, n = 20) =>
  [...standings(await record.items(), { at: day(n) }).values()]
    .filter(isListed)
    .map(({ decision }) => decision.text);

test("the check of a change sees how long both last and what they are about, after the step check", async () => {
  const lift = {
    sentence: "The ladder is used.",
    does: [["replaces", "no ladder"]] as [string, string][],
  };
  const typedAll = [typed(1, "no ladder"), typed(2, "use it")];
  const writes = { "no ladder": [{ applies: ["shed"] }], "use it": [lift] };
  const { of } = await read({ writes }, typedAll);
  const { earlier, new: newer } = of("check")[0]?.input.claims[0] ?? {};
  assert.deepEqual([earlier.lasts, earlier.applies], ["standing", ["shed"]]);
  assert.deepEqual([newer.lasts, newer.applies], ["standing", "unknown"]);
  // Only a step in the work takes nothing away, so nobody is asked.
  const step = await read({ writes, steps: [lift.sentence] }, typedAll);
  assert.deepEqual([step.of("check").length, await texts(step.record)], [0, ["no ladder"]]);
});

test("one that is to last until an event but names none is standing", async () => {
  const writes = { a: [{ lasts: "until" }], b: [{ lasts: "until", until: " " }] };
  const { decisions } = await read({ writes }, [typed(1, "a"), typed(2, "b")]);
  assert.deepEqual(
    decisions.map(({ lasts, until }) => [lasts, until]),
    [
      ["standing", undefined],
      ["standing", undefined],
    ],
  );
});

test("another run's reading is kept, and what was written beside this run's waits for the next run", async () => {
  const items = ["green", "no, blue"].map((text, n) =>
    at(`1${n}`, { ...typed(1, text), id: `m${n}` }),
  );
  const record = await recordOf(...items);
  const script = {
    writes: { green: [{}], "no, blue": [{ does: [["replaces", "green"]] }] },
  } as Script;
  const { models } = scripted(script);
  const other = { sentence: "The gate is shut.", words: "green", lasts: "standing" } as const;
  const more = { holdsBack: false, applies: "unknown" as const, does: [] };
  const racing = {
    ...models,
    answer: async (model: string, ask: Parameters<typeof models.answer>[1]) => {
      if (model === READERS.writer)
        await record.add({
          ...{ id: "m0-r", kind: "reading", saidAt: day(2), message: "m0", by: "other", text: "" },
          decisions: [{ ...other, ...more }],
        });
      return models.answer(model, ask);
    },
  } as typeof models;
  await writeDecisions(record, search, racing);
  assert.deepEqual(await texts(record), ["The gate is shut."]);
  await writeDecisions(record, search, models);
  assert.deepEqual(await texts(record), ["The gate is shut.", "no, blue"]);
});

test("a refused writer batch is split and only the message refused alone waits", async () => {
  const messages = ["oak", "pine", "elm", "ash"];
  const record = await recordOf(...messages.map((text, n) => at(`1${n}`, typed(n + 1, text))));
  const { models } = scripted({ writes: { oak: [{}], pine: [{}], elm: [{}], ash: [{}] } });
  const attempts: string[][] = [];
  const meter = new Meter();
  const counted = meter.counted({
    ...models,
    async answer(model, ask) {
      if (model === READERS.writer) {
        const thread: { message?: number; person: string }[] = JSON.parse(ask.prompt).thread;
        const batch = thread.filter((one) => one.message).map((one) => one.person);
        attempts.push(batch);
        if (batch.includes("pine")) throw Object.assign(new Error(), { statusCode: 400 });
      }
      return models.answer(model, ask);
    },
  });
  const { report, error } = await dream(
    [
      {
        name: "decisions",
        of: "messages",
        models: [READERS.writer],
        waiting: () => 0,
        run: (progress) =>
          writeDecisions(record, search, counted, { progress, feeder: { savingHistory: false } }),
      },
    ],
    record,
    meter,
  );
  assert.equal(error, undefined);
  assert.deepEqual(attempts, [messages, ["oak"], ["pine"], ["elm"], ["ash"]]);
  assert.deepEqual(await texts(record), ["oak", "elm", "ash"]);
  assert.deepEqual(report.steps[0]?.failed, { RequestRefused: 1 });
});

test("a message that failed is read again before a later one, which may lift what it held", async () => {
  const lift = { lasts: "once", does: [["ends", "no ladder"]] as [string, string][] };
  for (const first of ['"message": "no ladder"', '"person":"no ladder"']) {
    const record = await recordOf(typed(1, "no ladder"), typed(2, "use it"));
    const { models } = scripted({ writes: { "no ladder": [{}], "use it": [lift] } });
    let failed = 0;
    const flaky = {
      ...models,
      answer: async (model: string, ask: Parameters<typeof models.answer>[1]) => {
        if (ask.prompt.includes(first) && !failed++) throw new TypeError();
        return models.answer(model, ask);
      },
    } as typeof models;
    await writeDecisions(record, search, flaky, { progress: new Progress(3) });
    assert.ok(failed > 1);
    assert.deepEqual(await texts(record), []);
  }
});

test("a decision quote keeps the paste mark even if the writer returns an inner fragment", async () => {
  const text = "use this\n[pasted] oak";
  const { decisions, of } = await read(
    { writes: { [text]: [{ sentence: "Use oak.", words: "oak" }] } },
    [typed(1, text)],
  );
  assert.equal(of("find")[0]?.input.message, text);
  assert.equal(decisions[0]?.words, text);
});

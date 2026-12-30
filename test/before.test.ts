import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Chosen, dueIn, isPast, batchFor, readBefore } from "../src/before.ts";
import type { Item } from "../src/items.ts";
import type { NewMessage } from "../src/logs.ts";
import { Meter } from "../src/meter.ts";
import type { Models } from "../src/models.ts";
import { judge, JUDGES } from "../src/past-judge.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { day, late, said } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";

const typed = (n: number, session: string, answering: string, text: string): NewMessage => ({
  ...{ id: `m${n}`, kind: "message", saidAt: day(n), session, project: "shed", text },
  ...{ answering, answeringAt: day(n).replace("T09", "T08") },
});
const GREEN = "the shed is green";
const MESSAGES = [
  typed(1, "a", "Which colour?", GREEN),
  typed(2, "a", "It is painted.", "go on"),
  typed(3, "a", "The shed is blue now.", "no, green!"),
  typed(4, "b", "The shed is white.", "green, I said"),
  // The memory had told that session something the day before.
  typed(6, "a", "The shed is red.", "green, once more"),
  // Nobody chose this one.
  typed(3, "c", "Hello.", "a word elsewhere"),
].map((one, n) => ({ ...one, id: `m${n + 1}` }));
const again: { does: [string, string][] } = { does: [["again", GREEN]] };
const CHOSEN: Chosen = { sessions: ["a", "b"], timeZone: "UTC", now: day(9) };

/** Models that find that whoever says "green" to a session corrects it, if there is a decision. */
function world(meter: Meter) {
  const { models, asked } = scripted({
    writes: { [GREEN]: [{}], "no, green!": [again], "green, I said": [again] },
  });
  const judged: string[] = [];
  const answer: Models["answer"] = async (model, ask) => {
    meter.spent(model, 0.01);
    const { thread, decisions } = ask.prompt.startsWith("{") ? JSON.parse(ask.prompt) : {};
    if (!decisions?.[0]?.decided) return models.answer(model, ask);
    const found = thread.flatMap(({ entry, person }: { entry: number; person?: string }) =>
      person?.includes("green") ? [{ entry, about: 1, why: "So.", answer: "yes" }] : [],
    );
    judged.push(...decisions.map(({ says }: { says: string }) => says));
    return ask.schema.parse({ found });
  };
  return { models: meter.counted({ ...models, answer }), asked, judged };
}

async function computer(t: { after(end: () => Promise<void>): void }, ...items: Item[]) {
  const dir = await mkdtemp(join(tmpdir(), "before-"));
  t.after(() => rm(dir, { recursive: true }));
  const usage = new Usage(new LocalFolder(dir), "feeder");
  await usage.add({
    ...{ at: day(5), kind: "told", session: "a", on: "SessionStart", messages: [] },
    ...{ characters: 1, left: 0 },
  });
  const record = await recordOf(...items);
  const run = async (goOn = false) => {
    const meter = new Meter();
    const { models, asked, judged } = world(meter);
    const settings = { record, search, models, messages: MESSAGES, repositories: new Map(), usage };
    const outcome = await readBefore(settings, CHOSEN, { sample: 2, goOn, meter });
    return { ...outcome, asked: asked.length + judged.length, judged, usd: meter.total };
  };
  return { record, usage, run };
}

test("a sample is read and priced, the rest only when told to, and nothing twice", async (t) => {
  const { record, usage, run } = await computer(t);
  await assert.rejects(run(true), /without --go-on/);
  assert.deepEqual(await record.items(), []);

  const saved = async () =>
    (await record.items()).flatMap(({ id, kind }) => (kind === "message" ? [id] : []));
  const first = await run();
  assert.deepEqual([await saved(), first.before], [["m1", "m2"], undefined]);
  const { report } = first.did ?? assert.fail("No sample was read.");
  const priced = first.price?.steps.filter(({ waiting }) => waiting) ?? [];
  assert.deepEqual(
    priced.map(({ step, waiting }) => [step, waiting]),
    [
      ["messages", 2],
      ["decisions", 2],
      ["corrections", 2],
    ],
  );
  // Two were read, so the other two cost as much. Saving asked no model here.
  const spent = report.steps.filter(({ usd }) => usd).map(({ step, usd }) => [step, usd]);
  assert.deepEqual(
    spent,
    priced.slice(1).map(({ step, usd }) => [step, usd]),
  );
  assert.equal(priced[0]?.usd, null);

  const { before, price, judged } = await run(true);
  assert.equal(price, undefined);
  assert.deepEqual(new Set(judged), new Set([GREEN]));
  assert.deepEqual((await saved()).sort(), ["m1", "m2", "m3", "m4"]);
  const { typed, sessions, from, to, repeated, against } = before ?? assert.fail("No numbers.");
  assert.deepEqual([typed, sessions, from, to], [4, 2, "2031-04-01", "2031-04-04"]);
  assert.deepEqual(repeated, { count: 2, saidThere: 1 });
  assert.deepEqual(against, { count: 2, saidThere: 1, unsure: 0, differed: 0 });
  assert.deepEqual(JSON.parse((await usage.storage.read("daily/before.json")) ?? ""), before);

  const last = await run();
  assert.deepEqual([last.asked, last.usd], [0, 0]);
  assert.deepEqual({ ...last.before, madeAt: "" }, { ...before, madeAt: "" });
});

test("what others typed and nobody read yet stops it, as it would be paid for too", async (t) => {
  const other = { ...late, ...typed(2, "c", "Hello.", "something else") } as Item;
  const { run } = await computer(t, other);
  await assert.rejects(run(), /^Error: 1 other messages/);
});

test("the past of a copy is its original's until then, and ends when the memory first told it", () => {
  const copy = { ...late, id: "c", kind: "copy", session: "b", of: "a", until: day(3) } as Item;
  const told = (session: string, at: string) => ({
    ...{ at, kind: "told" as const, source: "hook" as const, v: 1 as const, session, on: "x" },
    ...{ messages: [], characters: 1, left: 0 },
  });
  const days = (events: Parameters<typeof isPast>[1], more: Partial<Chosen> = {}) => {
    const is = isPast([copy], events, { ...CHOSEN, sessions: ["b"], ...more });
    return ["a", "b", "c"].map((session) =>
      [1, 2, 3, 4, 5, 9].filter((n) => is({ session, saidAt: day(n) })),
    );
  };
  assert.deepEqual(days([]), [[1, 2, 3], [1, 2, 3, 4, 5], []]);
  assert.deepEqual(days([told("b", day(5))]), [[1, 2, 3], [1, 2, 3, 4], []]);
  assert.deepEqual(days([told("a", day(2))]), [[1], [1], []]);
  // The original went on by itself.
  assert.deepEqual(days([told("a", day(4))]), [[1, 2, 3], [1, 2, 3, 4, 5], []]);
  const auckland = { from: "2031-04-02", to: "2031-04-02", timeZone: "Pacific/Auckland" };
  assert.deepEqual(days([], auckland), [[2], [2], []]);
});

test("only what held for its project before the session wrote is judged, a message once", async () => {
  const message = { ...late, ...typed(5, "a", "The door is white.", "no, green!") } as Item;
  const since = day(5).replace("T09:00", "T08:30");
  const items = [
    ...said("green", 1, { applies: ["shed"] }),
    ...said("red", 1, { applies: ["barn"] }),
    ...said("once", 2, { applies: ["shed"], lasts: "once" }),
    // Said elsewhere when the session had written already.
    ...said("late", 5, { applies: ["shed"], saidAt: since }, { saidAt: since }),
    message,
  ];
  const ids = new Set([message.id]);
  const [due, ...more] = dueIn(items, [], ids);
  assert.ok(due);
  assert.deepEqual(more, []);
  const { asked, judged } = await batchFor(due, items, search);
  assert.deepEqual([asked.map(({ of }) => of.id), judged.length], [["green"], 1]);
  const event = { at: day(6), kind: "against", source: "feeder", v: 1, session: "a" } as const;
  assert.deepEqual(
    dueIn(items, [{ ...event, message: message.id, answers: [], result: "no" }], ids),
    [],
  );
});

test("the historical deciding judge gets just the disputed decision and exchange", async () => {
  const message = { ...late, ...typed(5, "a", "The door is white.", "no, green!") } as Item;
  const items = [
    ...said("green", 1, { applies: ["shed"] }),
    ...said("hinges", 2, { applies: ["shed"] }),
    message,
  ];
  const [due] = dueIn(items, [], new Set([message.id]));
  assert.ok(due);
  const batch = await batchFor(due, items, search);
  assert.equal(batch.asked.length, 2);
  batch.entries.unshift({
    message: "earlier",
    whose: "person",
    at: day(5),
    words: "Unrelated.".repeat(100),
  });
  const lengths: number[] = [];
  const { models } = world(new Meter());
  const answer: Models["answer"] = async (model, ask) => {
    const { thread, decisions, claims } = JSON.parse(ask.prompt);
    lengths.push(
      thread.map((e: { person?: string; session?: string }) => e.person ?? e.session).join("")
        .length,
    );
    if (model === "google/gemini-3.8-flash") {
      assert.deepEqual(claims, [{ claim: 1, entry: 3, decision: 2 }]);
      assert.deepEqual(
        decisions.map((d: { number: number }) => d.number),
        [2],
      );
      assert.deepEqual(
        thread.map((e: { entry: number }) => e.entry),
        [2, 3],
      );
      return ask.schema.parse({ answers: [{ claim: 1, why: "Corrected.", answer: "yes" }] });
    }
    return ask.schema.parse({
      found: model === JUDGES.one ? [{ entry: 3, about: 2, why: "Corrected.", answer: "yes" }] : [],
    });
  };
  const events = await judge({ ...models, answer }, batch);
  const relevant = "The door is white.no, green!".length;
  const whole = relevant + "Unrelated.".length * 100;
  assert.deepEqual(lengths, [whole, whole, relevant]);
  assert.deepEqual(
    events.flatMap((e) => (e.kind === "against" ? e.answers.map((a) => a.model) : [])),
    Object.values(JUDGES),
  );
});

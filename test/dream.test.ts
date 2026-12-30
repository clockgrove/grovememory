import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dream, estimate, stepsOf } from "../src/dream.ts";
import { Progress, SetupError } from "../src/failure.ts";
import type { Item } from "../src/items.ts";
import { messagesIn, type NewMessage } from "../src/logs.ts";
import { Meter } from "../src/meter.ts";
import type { Models } from "../src/models.ts";
import { nameFinder } from "../src/names.ts";
import { MemoryRecord } from "../src/record.ts";
import type { Storage } from "../src/storage.ts";
import { isListed, standings } from "../src/view.ts";
import { type Script, scripted, search } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";
import { testRedactor } from "./helpers/redactor.ts";

/** What was typed, in order, and what is written from it. */
const TYPED = [
  "the shed is green",
  "wait until the fence is dry",
  "ugh, not again",
  "the shed is blue",
  "open on Sundays",
  "go on",
  "the shed is red",
];
const SCRIPT: Script = {
  writes: {
    "the shed is green": [{}],
    "wait until the fence is dry": [{ lasts: "until", until: "the fence is dry" }],
    "the shed is blue": [{ does: [["replaces", "the shed is green"]] }],
    "open on Sundays": [{}],
    "the shed is red": [{ does: [["replaces", "the shed is blue"]] }],
  },
  shows: { "wait until the fence is dry": ["happened", "It is dry."] },
};
const HOLDS = ["open on Sundays", "the shed is red"];

/** Models that know the above, what each call was about, and what they charged. `fail` can throw for one. */
function world(fail: (what: string, text: string) => void = () => {}, script = SCRIPT) {
  const calls: string[] = [];
  let charged = 0;
  const { models: known, asked } = scripted(script);
  const models = (meter: Meter): Models =>
    meter.counted({
      ...known,
      async answer(model, ask) {
        const before = asked.length;
        const answer = await known.answer(model, ask);
        const what = asked.length > before ? (asked.at(-1)?.what ?? "") : "names";
        calls.push(what);
        const usd = 0.0001 + ask.prompt.length / 1e6;
        charged += usd;
        meter.spent(model, usd);
        fail(what, ask.prompt);
        return answer;
      },
    });
  return { models, calls, charged: () => charged };
}
type World = ReturnType<typeof world>;

function memory(): Storage {
  const files = new Map();
  return {
    create: async (path, text) => !files.has(path) && Boolean(files.set(path, text)),
    replace: async (path, text) => void files.set(path, text),
    append: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
    remove: async (path) => void files.delete(path),
    read: async (path) => files.get(path),
    list: async (folder) =>
      [...files.keys()].filter((path) => path.startsWith(`${folder}/`)).sort(),
  };
}

const hour = (n: number) => new Date(Date.UTC(2031, 3, 1 + n, 9)).toISOString();
const message = (text: string, n: number): NewMessage => ({
  ...{ id: `m${n}`, kind: "message", saidAt: hour(n), session: "a", project: "shed", text },
  ...(text === "go on" && { answering: "It is dry." }),
});
const ALL = TYPED.map(message);
const LATER = "2031-06-01T00:00:00.000Z";

const NOWHERE = { repositories: new Map() };

/** One run over these messages, as the command does it. */
async function run(
  storage: Storage,
  { models: of }: World,
  messages: NewMessage[],
  most?: number,
  ending?: AbortSignal,
) {
  const meter = new Meter(most);
  const models = of(meter);
  const record = new MemoryRecord(storage, testRedactor({ finder: nameFinder(models, {}) }));
  const steps = stepsOf({ record, search, models, messages, ...NOWHERE, env: {}, now: LATER });
  const foreseen = estimate(steps, await record.items());
  const done = await dream(steps, record, meter, undefined, ending);
  return { ...done, foreseen, items: await record.items() };
}
const holding = (items: Item[]) =>
  [...standings(items, { at: hour(8) }).values()]
    .filter(isListed)
    .map(({ decision }) => decision.text)
    .sort();
const spendings = (items: Item[]) =>
  items.filter((item) => item.kind === "spending").flatMap(({ models }) => models);
const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
const waiting = ({ steps }: { steps: { step: string; waiting: number | null }[] }) =>
  steps.filter(({ waiting }) => waiting).map(({ step, waiting }) => [step, waiting]);
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("logs become a record in which the right decisions hold, and the report adds up", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "logs-"));
  t.after(() => rm(dir, { recursive: true }));
  const rows = TYPED.flatMap((content, n) => [
    ...(content === "go on"
      ? [
          {
            ...{ type: "assistant", uuid: `r${n}`, timestamp: hour(n), sessionId: "a" },
            ...{ isSidechain: false },
            message: { role: "assistant", content: [{ type: "text", text: "It is dry." }] },
          },
        ]
      : []),
    {
      ...{ type: "user", uuid: `u${n}`, timestamp: hour(n), sessionId: "a", isSidechain: false },
      ...{ origin: { kind: "human" }, promptSource: "queued", queueSkipSlashCommands: true },
      message: { role: "user", content },
    },
  ]);
  await writeFile(join(dir, "a.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n"));
  const storage = memory();
  const models = world();
  const { report, items } = await run(storage, models, await messagesIn([dir]));
  assert.deepEqual(holding(items), HOLDS);
  assert.deepEqual([waiting(report), report.stopped], [[], undefined]);

  close(report.usd, models.charged());
  close(sum(report.steps.map(({ usd }) => usd)), report.usd);
  close(sum(Object.values(report.models)), report.usd);
  const kept = spendings(items);
  close(sum(kept.map(({ usd }) => usd)), report.usd);
  assert.equal(sum(kept.map(({ calls }) => calls)), models.calls.length);

  const before = models.calls.length;
  assert.equal((await run(storage, models, await messagesIn([dir]))).report.usd, 0);
  assert.equal(models.calls.length, before);
});

test("a run that is stopped anywhere is finished by the next, which asks little again", async () => {
  const whole = world();
  await run(memory(), whole, ALL);
  for (const part of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const storage = memory();
    const models = world();
    const first = await run(storage, models, ALL, whole.charged() * part);
    assert.equal(first.report.stopped, "The spending limit is reached.");
    assert.notDeepEqual(waiting(first.report), []);
    assert.ok(!("error" in first));
    const { report, items } = await run(storage, models, ALL);
    assert.deepEqual([waiting(report), holding(items)], [[], HOLDS]);
    close(sum(spendings(items).map(({ usd }) => usd)), models.charged());
  }
});

test("a run that is asked to end keeps all that it paid for, whatever it was at", async () => {
  const whole = world();
  await run(memory(), whole, ALL);
  for (const at of ["names", "find", "write", "watch"]) {
    const ending = new AbortController();
    const models = world((what) => {
      if (what === at) ending.abort();
    });
    const storage = memory();
    await run(storage, models, ALL, undefined, ending.signal);
    const first = models.charged();
    assert.ok(at === "watch" ? first <= whole.charged() : first < whole.charged(), at);
    const { report, items } = await run(storage, models, ALL);
    assert.deepEqual([waiting(report), holding(items)], [[], HOLDS]);
    assert.deepEqual(models.calls.sort(), whole.calls.toSorted());
  }
});

test("a run that is asked to end begins with nothing more", async () => {
  const saidAt = hour(0);
  const many = Array.from({ length: 200 }, (_, n) => ({ ...message(`shelf ${n}`, n), saidAt }));
  const storage = memory();
  for (const at of ["names", "find"]) {
    const ending = new AbortController();
    const models = world((what) => {
      if (what === at) ending.abort();
    });
    await run(storage, models, many, undefined, ending.signal);
    assert.equal(models.calls.filter((what) => what === at).length, 64);
  }
});

test("a long history is found and written some days at a time, so a run cut off has written much", async () => {
  const many = Array.from({ length: 200 }, (_, n) => message(`shelf ${n}`, n));
  const models = world(undefined, { writes: { "shelf 0": [{}], "shelf 199": [{}] } });
  await run(memory(), models, many);
  const finds = models.calls.slice(0, models.calls.indexOf("write"));
  assert.equal(finds.filter((what) => what === "find").length, 64);
});

test("what holds is the same when messages come day by day", async () => {
  const storage = memory();
  for (const one of ALL) await run(storage, world(), [one]);
  assert.deepEqual(holding((await run(storage, world(), ALL)).items), HOLDS);
});

test("what fails is tried again, then left with the reason, and holds up nothing else", async () => {
  let failed = 0;
  const flaky = world((what, text) => {
    if (what === "names" && text.includes("Sundays") && !failed++) throw new TypeError("no line");
    if (what === "find" && text.includes('"message": "the shed is green"')) throw new TypeError();
  });
  const storage = memory();
  const { report, items } = await run(storage, flaky, ALL);
  assert.deepEqual(waiting(report)[0], ["decisions", 1]);
  assert.deepEqual(
    report.steps.map(({ failed }) => failed),
    [{}, { TypeError: 1 }, {}, {}],
  );
  assert.deepEqual(holding(items), HOLDS);
  assert.deepEqual(waiting((await run(storage, world(), ALL)).report), []);
});

test("a failure that everything would meet ends the run with it and with what it cost", async () => {
  const refused = new SetupError("The key is refused.");
  const models = world((what) => {
    if (what === "write") throw refused;
  });
  const { report, error, items } = await run(memory(), models, ALL);
  assert.equal(error, refused);
  assert.equal(report.stopped, "SetupError");
  close(report.usd, models.charged());
  assert.equal(items.filter((item) => item.kind === "reading").length, 2);
});

test("two runs at once make one record", async () => {
  const storage = memory();
  await Promise.all([run(storage, world(), ALL), run(storage, world(), ALL)]);
  const { report, items } = await run(storage, world(), ALL);
  assert.deepEqual([waiting(report), holding(items)], [[], HOLDS]);
  assert.equal(report.usd, 0);
  assert.equal(items.filter((item) => item.kind === "decision").length, 5);
});

test("an estimate asks nothing, knows nothing at first, and after a sample is near the charge", async () => {
  const many = Array.from({ length: 200 }, (_, n) =>
    message(`shelf ${n} is ${"very ".repeat(n % 9)}full`, n),
  );
  const writes = Object.fromEntries(many.map(({ text }) => [text, [{}]]));
  const storage = memory();
  const sample = await run(storage, world(undefined, { writes }), many.slice(-60));
  assert.equal(sample.foreseen.usd, null);
  assert.partialDeepStrictEqual(sample.foreseen.steps, [
    { step: "messages", waiting: 60, usd: null },
    { step: "decisions", waiting: 60, usd: null },
    { step: "evidence", waiting: null, usd: null },
    { step: "events", waiting: null, usd: null },
  ]);
  const { foreseen, report } = await run(storage, world(undefined, { writes }), many);
  assert.equal(foreseen.steps[0]?.waiting, 140);
  for (const [at, { step, waiting, usd }] of foreseen.steps.entries()) {
    const did = report.steps[at];
    assert.equal(waiting, did?.did, step);
    assert.ok(Math.abs((usd ?? 0) - (did?.usd ?? 0)) <= 0.2 * (did?.usd ?? 0), `${step}: ${usd}`);
  }
});

test("the writer is a setting", async () => {
  const { models, asked } = scripted({ writes: { "paint it": [{}] } });
  const record = await recordOf(message("paint it", 1) as Item);
  const env = { GROVEMEMORY_WRITER: "maker/other" };
  const steps = stepsOf({ record, search, models, messages: [], ...NOWHERE, env, now: LATER });
  await steps.find(({ name }) => name === "decisions")?.run(new Progress());
  assert.equal(asked.find(({ what }) => what === "write")?.model, "maker/other");
});

test("a run looks on GitHub for the work that a decision waits for", async () => {
  const until = "the gate is in";
  const writes = { "wait for the gate": [{ lasts: "until", until, applies: ["shed"] }] };
  const { models } = scripted({ writes, github: { "wait for the gate": "The gate" } });
  const record = await recordOf(message("wait for the gate", 0) as Item);
  const event = { what: "pull request", which: "#1", title: "The gate", became: "merged" } as const;
  const steps = stepsOf({
    ...{ record, search, models, messages: [], env: {}, now: hour(2) },
    repositories: new Map([["shed", { address: "robin/shed", id: "1" }]]),
    nowCalled: async (address) => ({ address, id: "1", push: true }),
    happened: async (_, day) => (day === hour(1).slice(0, 10) ? [{ ...event, at: hour(1) }] : []),
  });
  for (const step of steps) await step.run(new Progress());
  assert.equal(steps.at(-1)?.waiting(await record.items(), 0), 0);
  assert.equal([...standings(await record.items()).values()][0]?.state, "happened");
});

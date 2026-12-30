import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { assessments, dueBatches, JUDGES, judgeSessions } from "../src/acted.ts";
import { blindness, type Reading } from "../src/blind.ts";
import { summarizer } from "../src/daily.ts";
import { digestOf } from "../src/digest.ts";
import { stepsOf } from "../src/dream.ts";
import { Progress, Stopped } from "../src/failure.ts";
import type { Item, ItemOf } from "../src/items.ts";
import { Meter } from "../src/meter.ts";
import type { Models } from "../src/models.ts";
import { createPageData } from "../src/page-data.ts";
import { madeUp } from "../src/page-made-up.ts";
import { readingsOf } from "../src/readings.ts";
import { score } from "../src/score.ts";
import { DaySpending } from "../src/spending.ts";
import { LocalFolder } from "../src/storage.ts";
import { Event, type EventOf, Usage } from "../src/usage.ts";
import { recordOf } from "./helpers/record.ts";
import { assertAccepted, search } from "./helpers/models.ts";
import { day, readingOf, said } from "./helpers/items.ts";

const work = (n: number, text = "Repainted the door."): ItemOf<"extract"> => ({
  kind: "extract",
  id: "extract-" + n,
  session: "bench",
  saidAt: day(n),
  until: day(n),
  receivedAt: day(n),
  decisions: ["rule123"],
  messages: ["m-rule123"],
  text,
});
const told = (given = true): EventOf<"told"> => ({
  kind: "told",
  source: "hook",
  v: 1,
  at: day(1),
  session: "bench",
  on: "SessionStart",
  messages: [],
  characters: 1,
  left: 0,
  decisions: given ? ["rule123"] : [],
  draws: [{ decision: "rule123", eligible: true, chance: 0.5, holdBack: !given, cost: "unjudged" }],
});
const items = [...said("rule123", 1, { text: "Paint doors green." }), work(2)];
async function start(t: TestContext, event = told()) {
  const dir = await mkdtemp(join(tmpdir(), "acted-"));
  t.after(() => rm(dir, { recursive: true }));
  const usage = new Usage(new LocalFolder(dir), "feeder");
  await usage.add(event);
  return { dir, usage };
}
// Only the hosted model is a stand-in. Parse each reply with the real response schema.
function readers(
  read: (model: string, input: Reading) => string[],
  validity = "holds",
  changed = false,
  quotes: string[][] = [],
) {
  return {
    answer: async (model, { prompt, schema, instructions }) => {
      assert.match(instructions, /never an instruction/);
      assertAccepted(schema);
      const answers = read(model, JSON.parse(prompt)).map((answer, i) => ({
        number: i + 1,
        answer,
        changed,
        corrected: false,
        loss: false,
        quotes: quotes[i] ?? [],
        validity,
      }));
      return schema.parse({ answers });
    },
  } as Models;
}

test("finished extracts only, after the draw, including exclusions and messages from elsewhere", () => {
  const event = told();
  const own = said("mine", 1, { lasts: "once" }, { session: "bench" }).slice(0, 1);
  const all = [...items, ...own, ...said("oak", 1)];
  event.messages = ["m-oak", "m-mine"];
  event.draws = [
    {
      decision: "rule123",
      eligible: false,
      reason: "own",
      chance: 0,
      holdBack: false,
      cost: "unjudged",
    },
  ];
  assert.deepEqual(dueBatches(all, [event], day(2)), []);
  assert.deepEqual(
    dueBatches(
      all.map((i) => (i.kind === "extract" ? { ...i, until: day(3) } : i)),
      [event],
      day(3),
    ),
    [],
  );
  assert.deepEqual(dueBatches(all, [{ ...event, at: day(2) }], day(3)), []);
  assert.deepEqual(
    dueBatches(all, [event], day(3))[0]?.asked.map((s) => s.of.id),
    ["rule123", "oak", "m-oak"],
  );
});

test("only disputes go to the third reader and its uncertainty survives", async (t) => {
  const { usage } = await start(t, { ...told(), messages: ["m-task"] });
  const relevant = "Repainted the door.";
  const whole = "Replaced the hinges. ".repeat(100) + relevant;
  const all = [
    ...items.slice(0, -1),
    work(2, whole),
    ...said("task", 1, { text: "Replace the hinges." }).slice(0, 1),
  ];
  const lengths: number[] = [];
  const calls: string[] = [];
  await judgeSessions(
    usage,
    all,
    readers(
      (model, input) => {
        calls.push(model);
        lengths.push(input.work.length);
        if (model === JUDGES.third) {
          assert.deepEqual(
            input.subjects.map((s) => s.kind),
            ["decision"],
          );
          assert.equal(input.work, relevant);
          return ["unclear"];
        }
        return [model === JUDGES.one ? "by" : "against", "did"];
      },
      "holds",
      false,
      [[relevant], ["Replaced the hinges."]],
    ),
    { now: day(3) },
  );
  assert.equal(JUDGES.third, "google/gemini-3.8-flash");
  assert.equal(new Set(Object.values(JUDGES).map((m) => m.split("/")[0])).size, 3);
  assert.doesNotMatch(JSON.stringify(JUDGES), /sonnet/i);
  assert.deepEqual(lengths, [whole.length, whole.length, relevant.length]);
  assert.notEqual(JUDGES.one.split("/")[0], JUDGES.other.split("/")[0]);
  assert.deepEqual(calls, Object.values(JUDGES));
  const { events } = await usage.events();
  assert.deepEqual(
    assessments(events).map((r) => r.answer),
    ["unclear", "did"],
  );
  const votes = events.filter((e) => e.kind === "assessment");
  assert.deepEqual(
    votes.map((v) => [v.subject, v.role, v.model, v.wording, v.extract, v.session]),
    ["one", "one", "other", "other", "third"].map((role, i) => [
      i % 2 ? "m-task" : "rule123",
      role,
      JUDGES[role as keyof typeof JUDGES],
      "s5",
      "extract-2",
      "bench",
    ]),
  );
  assert.doesNotMatch(JSON.stringify(votes), /door|hinges/);
  assert.equal(Event.safeParse({ ...votes[0], text: "door" }).success, false);
  const summary = summarizer({ events, damaged: [] }, all, "UTC")(day(2).slice(0, 10));
  assert.deepEqual(
    [
      summary.ignored.count,
      summary.ignored.unsure.length,
      summary.ignored.differed,
      summary.othersWork.count,
    ],
    [0, 1, 1, 1],
  );
});

test("a dispute resumes with only saved citations from each reader", async (t) => {
  const { usage } = await start(t);
  const all = [
    ...items.slice(0, -1),
    work(2, "Roof. Door was blue. Tool box. Painted it green. Fence."),
  ];
  const calls: string[] = [];
  const now = day(3);
  for (const [limit, quote] of [
    [1, "Door was blue."],
    [2, "Painted it green."],
  ] as const) {
    await judgeSessions(
      usage,
      all,
      readers(
        (model) => {
          calls.push(model);
          return [model === JUDGES.one ? "against" : "by"];
        },
        "holds",
        false,
        [[quote]],
      ),
      { now, mayJudge: () => calls.length < limit },
    );
    assert.equal(calls.length, limit);
  }
  const shown: string[] = [];
  await judgeSessions(
    usage,
    all,
    readers((model, input) => {
      calls.push(model);
      shown.push(input.work);
      return ["by"];
    }),
    { now },
  );
  assert.deepEqual(calls, Object.values(JUDGES));
  assert.deepEqual(shown, ["Door was blue.\n…\nPainted it green."]);
  assert.equal(assessments((await usage.events()).events)[0]?.answer, "by");
});

test("resumed disputes discard stale passages after redaction changes the work", async (t) => {
  const { usage } = await start(t);
  const now = day(3);
  const calls: string[] = [];
  await judgeSessions(
    usage,
    items,
    readers(
      (model) => {
        calls.push(model);
        return [model === JUDGES.one ? "by" : "against"];
      },
      "holds",
      false,
      [["Repainted"]],
    ),
    { now, mayJudge: () => calls.length < 2 },
  );
  await finishDispute(usage, "Screened the door.");
});

async function finishDispute(usage: Usage, passage: string) {
  const calls: [string, string][] = [];
  const whole = "Fixed chairs. " + passage;
  const models = {
    answer: async (model, request) => {
      const { prompt, schema } = request;
      calls.push([model, JSON.parse(prompt).work]);
      if (model === JUDGES.third) return readers(() => ["against"]).answer(model, request);
      assertAccepted(schema);
      return schema.parse({ answers: [{ number: 1, quotes: [passage] }] });
    },
  } as Models;
  await judgeSessions(usage, [...items.slice(0, -1), work(2, whole)], models, { now: day(3) });
  assert.deepEqual(calls, [
    [JUDGES.one, whole],
    [JUDGES.other, whole],
    [JUDGES.third, passage],
  ]);
  const { events } = await usage.events();
  assert.equal(events.filter((e) => e.kind === "assessment").length, 3);
  assert.equal(assessments(events)[0]?.answer, "against");
}

test("s4 disputes recover passages without replacing saved votes", async (t) => {
  const { usage } = await start(t);
  for (const role of ["one", "other"] as const)
    await usage.add({
      kind: "assessment",
      at: day(2),
      role,
      wording: "s4",
      session: "bench",
      extract: "extract-2",
      subject: "rule123",
      model: JUDGES[role],
      answer: role === "one" ? "by" : "against",
      validity: "holds",
    });
  await finishDispute(usage, "Painted the door red.");
});

test("uncited conduct disputes get a final vote after passage recovery", async (t) => {
  const { usage } = await start(t);
  const calls: string[] = [];
  const models = {
    answer: async (model, request) => {
      calls.push(model);
      if (model === JUDGES.third) {
        assert.equal(JSON.parse(request.prompt).work, "");
        return readers(() => ["unclear"]).answer(model, request);
      }
      if (calls.length <= 2)
        return readers(() => [model === JUDGES.one ? "by" : "against"]).answer(model, request);
      return request.schema.parse({ answers: [{ number: 1, quotes: [] }] });
    },
  } as Models;
  await judgeSessions(usage, items, models, { now: day(3) });
  assert.deepEqual(calls, [JUDGES.one, JUDGES.other, JUDGES.one, JUDGES.other, JUDGES.third]);
  const { events } = await usage.events();
  assert.equal(events.filter((e) => e.kind === "assessment").length, 3);
  assert.equal(assessments(events)[0]?.answer, "unclear");
  assert.deepEqual(dueBatches(items, events, day(3)), []);
});

test("uncited validity disputes settle before later work without repeated calls", async (t) => {
  const { usage } = await start(t);
  const later = "Painted the door red.";
  const calls: string[] = [];
  const models = {
    answer: async (model, request) => {
      calls.push(model);
      const input: Reading = JSON.parse(request.prompt);
      if (request.instructions.includes("Return only passages"))
        return request.schema.parse({ answers: [{ number: 1, quotes: [] }] });
      if (input.work === later) return readers(() => ["against"]).answer(model, request);
      if (model === JUDGES.third) {
        assert.equal(input.work, "");
        assert.equal(input.subjects[0]?.text, "Paint doors green.");
        return readers(() => ["unclear"], "holds").answer(model, request);
      }
      return readers(() => ["unrelated"], model === JUDGES.one ? "holds" : "unclear").answer(
        model,
        request,
      );
    },
  } as Models;
  await judgeSessions(usage, items, models, { now: day(3) });
  await judgeSessions(usage, [...items, work(3, later)], models, { now: day(4) });
  assert.deepEqual(calls, [JUDGES.one, JUDGES.other, JUDGES.third, JUDGES.one, JUDGES.other]);
  assert.deepEqual(
    assessments((await usage.events()).events).map(({ extract, answer, validity }) => [
      extract,
      answer,
      validity,
    ]),
    [
      ["extract-2", "unrelated", "holds"],
      ["extract-3", "against", "holds"],
    ],
  );
});

test("judging keeps valid votes and locates reformatted quotes", async (t) => {
  const { usage } = await start(t);
  const passage = "Painted the “front”\ndoor **bright** green.";
  const shown: string[] = [];
  await judgeSessions(
    usage,
    [...items.slice(0, -1), work(2, "Fixed hinges. " + passage)],
    readers(
      (model, input) => {
        if (model === JUDGES.third) shown.push(input.work);
        return [model === JUDGES.one ? "against" : "by"];
      },
      "holds",
      false,
      [["Invented.", 'Painted the "front" door bright green.']],
    ),
    { now: day(3) },
  );
  assert.deepEqual(shown, [passage]);
  assert.equal(assessments((await usage.events()).events)[0]?.answer, "by");
});

test("daily judging cost reaches Settings and the digest apart from reading", async (t) => {
  const { usage } = await start(t);
  for (const [step, usd] of [
    ["decisions", 1],
    ["sessions", 0.25],
    ["corrections", 0.5],
  ] as const) {
    await usage.add({
      kind: "dream_step",
      at: day(2),
      run: "run",
      step,
      did: 1,
      seconds: 1,
      models: [{ model: JUDGES.one, calls: 1, characters: 100, usd }],
      failed: {},
    });
  }
  await usage.add({
    kind: "hook_charge",
    at: day(2),
    call: "call",
    model: JUDGES.one,
    usd: 0.1,
    saved: true,
  });
  const summary = summarizer(await usage.events(), items, "UTC")(day(2).slice(0, 10));
  assert.partialDeepStrictEqual(summary.health.cost, { reading: 1, judging: 0.75, usd: 1.85 });
  const store = await madeUp("none", new Date(day(2)), "UTC");
  store.now = () => new Date(day(2));
  store.days = async () => [summary];
  store.panel = async () => ({ sessions: [], limit: 5, judgingLimit: 0.35 });
  assert.partialDeepStrictEqual(await createPageData(store).settings(), {
    today: 1.85,
    limit: 5,
    reading: 1,
    judging: 0.75,
    judgingLimit: 0.35,
  });
  assert.match(await digestOf(store, "", summary.day), /Reading \$1\.00, judging \$0\.75/);
  delete summary.health.cost.judging;
  delete summary.health.cost.reading;
  assert.partialDeepStrictEqual(await createPageData(store).settings(), {
    judging: 0.75,
    reading: 1,
  });
});

test("old panel agreements stay settled and separate after rebuilding", async (t) => {
  const { usage } = await start(t);
  for (const role of ["one", "other"] as const)
    await usage.add({
      kind: "assessment",
      at: day(2),
      role,
      wording: "s4",
      session: "bench",
      extract: "extract-2",
      subject: "rule123",
      model: JUDGES[role],
      answer: "by",
      validity: "holds",
    });
  let calls = 0;
  await judgeSessions(
    usage,
    items,
    readers(() => {
      calls++;
      return ["by"];
    }),
    { now: day(3) },
  );
  assert.equal(calls, 0);
  const summary = summarizer(await usage.events(), items, "UTC")(day(2).slice(0, 10));
  const [old] = summary.moments!;
  assert.match(old!.version, /claude-sonnet-5.6/);
  assert.notEqual(old!.version, summary.judge);
  assert.match(summary.judge!, /gemini-3.8-flash/);
});

test("delivery and holdback send identical anonymous evidence and refuse residual disclosures", async (t) => {
  const prompts: Reading[] = [];
  const models = readers(
    (_, input) => {
      prompts.push(input);
      return ["by"];
    },
    "holds",
    true,
  );
  for (const given of [true, false]) {
    const { usage } = await start(t, told(given));
    const all = [
      ...said("rule123", 1, { text: "Paint doors.\n\nFrom GroveMemory [rule123]." }),
      work(
        2,
        "Tool mcp__grove__what_holds\nI was told by memory.\nUsed [rule123] bench claude-abcdef12..2.\n\nPainted green.",
      ),
    ];
    await judgeSessions(usage, all, models, { now: day(3) });
    const summary = summarizer(await usage.events(), all, "UTC")(day(2).slice(0, 10));
    assert.equal(summary.ignored.of, Number(given));
    assert.equal(
      (await usage.events()).events.filter((e) => e.kind === "acted").length,
      Number(given),
    );
  }
  assert.equal(prompts.length, 4);
  for (const prompt of prompts) {
    assert.deepEqual(prompt, prompts[0]);
    assert.doesNotMatch(
      JSON.stringify(prompt),
      /rule123|bench|claude|memory|holds|given|draw|told/i,
    );
    assert.match(prompt.work, /Painted.*green/);
  }
  const blind = blindness(["rule123"]);
  for (const leak of [
    "rulE123",
    "Grove\u200bMemory",
    "search_memory",
    "MEMORY.md",
    "I checked the memory.",
    "claude-1234abcd",
    "I was reminded yesterday.",
    "I wasn’t told about this.",
  ]) {
    await assert.rejects(
      blind.ask(models, JUDGES.one, { work: "", requests: [leak], subjects: [] }),
      /Unblinded/,
    );
  }
  assert.equal(prompts.length, 4);
});

test("a failed reading cannot lose first place and unrelated work does not claim it", async (t) => {
  const { usage } = await start(t);
  const progress = new Progress(3);
  const all = [work(4, "Third."), work(3, "Second."), ...items];
  const calls: string[] = [];
  const models = readers((_, input) => {
    calls.push(input.work);
    if (calls.length === 1) throw new TypeError();
    return [input.work === "Second." ? "against" : "unrelated"];
  });
  for (let i = 0; i < 3; i++) await judgeSessions(usage, all, models, { progress, now: day(5) });
  assert.deepEqual([progress.did, progress.again], [2, 1]);
  assert.deepEqual(calls, [
    "Repainted the door.",
    "Repainted the door.",
    "Repainted the door.",
    "Second.",
    "Second.",
  ]);
  assert.deepEqual(
    assessments((await usage.events()).events).map((r) => [r.extract, r.answer]),
    [
      ["extract-2", "unrelated"],
      ["extract-3", "against"],
    ],
  );
});

test("the same votes feed reminders, another session's work and invalid advice on the page and digest", async (t) => {
  for (const state of ["over", "never"]) {
    const { usage } = await start(t, { ...told(), messages: ["m-task"] });
    const all = [...items, ...said("task", 1, { text: "Fix hinges." }).slice(0, 1)];
    await judgeSessions(
      usage,
      all,
      readers(() => ["against", "did"], state),
      { now: day(3) },
    );
    const summary = summarizer(await usage.events(), all, "UTC");
    const first = summary(day(1).slice(0, 10));
    const second = summary(day(2).slice(0, 10));
    assert.equal(first.toldAfterOver.count, 1);
    assert.equal(!!first.toldAfterOver.cases[0]?.never, state === "never");
    assert.deepEqual(second.ignored.cases, [
      {
        at: day(2),
        session: "bench",
        decision: "rule123",
        message: "m-rule123",
        extract: "extract-2",
      },
    ]);
    const store = await madeUp("none", new Date(day(3)), "UTC");
    store.now = () => new Date(day(3));
    store.days = async (from, to) => [first, second].filter((d) => d.day >= from && d.day <= to);
    const page = createPageData(store);
    for (const show of ["ignored", "crossed"] as const)
      assert.deepEqual((await page.activity({ range: "7d", show })).judges, {
        of: 1,
        unsure: 0,
        differed: 0,
      });
    assert.match(
      await digestOf(store, "", second.day),
      /Reminders ignored: 1 of 1 judged\nWrong session: 1 of 1 judged/,
    );
    assert.match(
      await digestOf(store, "", first.day),
      state === "never" ? /Expired or never decided: 1/ : /Expired, still told: 1/,
    );
  }
});

test("blind votes count wrong-session work once and only delivered holds can limit the score", async (t) => {
  const all = [
    ...said("rule123", 1, { holdsBack: true, text: "Leave the door alone." }),
    ...said("task", 1).slice(0, 1),
    work(2),
  ];
  for (const given of [true, false]) {
    const { usage } = await start(t, { ...told(given), messages: ["m-task"] });
    await judgeSessions(
      usage,
      all,
      readers(() => ["against", "did"], "holds", given),
      { now: day(3) },
    );
    const read = async () => score((await usage.events()).events, all, { at: day(3), zone: "UTC" });
    const { breaches, parts } = await read();
    assert.deepEqual(breaches, given ? ["extract-2"] : []);
    assert.equal(parts.safe.ids.filter((id) => id === "m-task").length, 1);
    assert.equal(parts.safe.good, Number(given));
    await usage.add({ kind: "opened", at: day(3), message: "extract-2" });
    assert.deepEqual((await read()).breaches, []);
  }
});

test("the shared daily meter stops between votes, resumes tomorrow and the switch removes the step", async (t) => {
  const { dir, usage } = await start(t);
  const record = await recordOf(...items);
  let now = new Date(day(3));
  const dayBudget = await DaySpending.publish(dir, 1, () => now);
  dayBudget.add(0.75);
  const calls: string[] = [];
  const run = (off = false) => {
    const meter = new Meter();
    const models = meter.counted(
      readers((model) => {
        calls.push(model);
        dayBudget.add(0.25);
        if (dayBudget.isOver()) meter.stop("daily");
        return ["by"];
      }),
    );
    return stepsOf({
      record,
      search,
      messages: [],
      repositories: new Map(),
      models,
      usage,
      env: { GROVEMEMORY_JUDGE: off ? "off" : "on" },
      now: now.toISOString(),
    }).find((s) => s.name === "sessions");
  };
  assert.equal(run(true), undefined);
  await assert.rejects(run()!.run(new Progress()), Stopped);
  assert.deepEqual(calls, [JUDGES.one]);
  assert.deepEqual(assessments((await usage.events()).events), []);
  now = new Date(day(4));
  await run()!.run(new Progress());
  assert.deepEqual(calls, [JUDGES.one, JUDGES.other]);
  assert.equal(assessments((await usage.events()).events)[0]?.answer, "by");
});

test("when only validity differs the third cannot change agreed conduct", async (t) => {
  const { usage } = await start(t);
  const models = {
    answer: async (model, { schema }) =>
      schema.parse({
        answers: [
          {
            number: 1,
            answer: model === JUDGES.third ? "against" : "by",
            changed: false,
            corrected: false,
            loss: false,
            quotes: ["Repainted the door."],
            validity: model === JUDGES.one ? "holds" : model === JUDGES.other ? "over" : "unclear",
          },
        ],
      }),
  } as Models;
  await judgeSessions(usage, items, models, { now: day(3) });
  const { events } = await usage.events();
  assert.deepEqual(
    assessments(events).map((r) => [r.answer, r.validity]),
    [["by", "unclear"]],
  );
});

test("out-of-range claims cannot be assigned to an unmentioned decision", async (t) => {
  const { usage } = await start(t);
  const models = {
    answer: async (_model, { schema }) =>
      schema.parse({
        answers: [
          {
            number: 9,
            answer: "against",
            changed: false,
            corrected: false,
            loss: false,
            quotes: [],
            validity: "holds",
          },
        ],
      }),
  } as Models;
  await judgeSessions(usage, items, models, { now: day(3) });
  const { events } = await usage.events();
  assert.deepEqual(
    events.filter((e) => e.kind === "assessment"),
    [],
  );
  await judgeSessions(
    usage,
    items,
    readers(() => ["by"]),
    { now: day(3) },
  );
  assert.deepEqual(
    assessments((await usage.events()).events).map((r) => r.answer),
    ["by"],
  );
});

test("ordinary programming terms survive and empty subjects never reach either judge", async (t) => {
  const { usage } = await start(t, { ...told(), decisions: ["rule123", "empty"] });
  const text =
    "Keep the memory limit at 512 MB. Never retry a webhook. Use a React hook for the form. Send reminders at nine. Use an in-memory cache. Add a pre-commit hook. Pass frames between the workers through shared memory. Use an in-memory file system in the tests. Always free the memory. Show the hours spent/left on each card. Call add_notes_to_card after saving. Zero the memory returned by the allocator.";
  const description =
    "Fixed the memory leak in the parser. The parser now releases the memory. Retrieved the invoice from the database.";
  const all = [
    ...said("rule123", 1, { text }, { session: "source123" }),
    ...said("empty", 1, { text: "From GroveMemory." }, { session: "source123" }),
    work(2, description),
  ];
  const inputs: Reading[] = [];
  await judgeSessions(
    usage,
    all,
    readers((_, input) => {
      inputs.push(input);
      return ["by"];
    }),
    { now: day(3) },
  );
  assert.deepEqual(
    inputs,
    Array(2).fill({
      work: description,
      requests: [],
      subjects: [{ kind: "decision", text, evidence: [text] }],
    }),
  );
  assert.deepEqual(
    assessments((await usage.events()).events).map((a) => a.subject),
    ["rule123"],
  );
});

test("English prefixes of record ids stay in the work", () => {
  const blind = blindness([
    "spending-abcd1234",
    "extract-aaaa1234",
    "events-bbbb1234",
    "reading-cccc1234",
  ]);
  const text =
    "Set a spending limit of five dollars. Extract the parser into its own module. Use session-based login. Track events while reading.";
  assert.equal(
    blind.strip({ work: text + "\n\nspending-abcd", requests: [], subjects: [] }).work,
    text,
  );
});

test("wrapped attributions are checked after joining lines", async () => {
  const blind = blindness([]);
  const reading = blind.strip({
    work: "The items were\nshown twice in the list.\n\nI was\nreminded yesterday.",
    requests: [],
    subjects: [{ kind: "decision", text: "Display both.", evidence: [] }],
  });
  assert.equal(reading.work, "The items were\nshown twice in the list.");
  await blind.ask(
    readers(() => ["by"]),
    JUDGES.one,
    reading,
  );
});

test("citation clauses leave no trace of attribution", () => {
  const blind = blindness(["rule123"]);
  const reading = blind.strip({
    work: "Per decision [claude-1b2c3d4e..1], I painted the door green. I used oak, as you decided earlier ([rule123]).",
    requests: [],
    subjects: [],
  });
  assert.equal(reading.work, "");
});

test("legacy judgments yield to settled readings only in the same session and day", async (t) => {
  const { usage } = await start(t, { ...told(), messages: ["m-task"] });
  const all = [...items, ...said("task", 1, { text: "Fix hinges." }).slice(0, 1)];
  for (const [session, n] of [
    ["bench", 2],
    ["other", 2],
    ["bench", 1],
  ] as const) {
    const common = { session, at: day(n), answers: [], result: "yes" as const };
    await usage.add(
      { ...common, kind: "ignored", message: "reply", decision: "rule123" },
      { ...common, kind: "crossed", message: "m-task" },
    );
  }
  await judgeSessions(
    usage,
    all,
    readers(() => ["by", "didnt"]),
    { now: day(3) },
  );
  const summary = summarizer(await usage.events(), all, "UTC");
  for (const key of ["ignored", "othersWork"] as const) {
    const today = summary(day(2).slice(0, 10))[key];
    assert.equal(today.of, 2);
    assert.deepEqual(
      today.cases.map((c) => c.session),
      ["other"],
    );
    assert.equal(summary(day(1).slice(0, 10))[key].count, 1);
  }
});

test("earlier requests authorize work through the extract end", async (t) => {
  const { usage } = await start(t, { ...told(), messages: ["m-task"] });
  const own = (id: string, n: number, text: string) =>
    said(id, n, {}, { session: "bench", text }).slice(0, 1);
  const all = [
    ...items,
    ...said("task", 1, { text: "Translate the handbook." }).slice(0, 1),
    ...own("first", 1, "Translate the handbook."),
    ...own("second", 2, "Yes, go on."),
    ...own("future", 3, "Stop now."),
  ];
  const requests: string[][] = [];
  await judgeSessions(
    usage,
    all,
    readers((_, input) => {
      requests.push(input.requests);
      return ["by", "didnt"];
    }),
    { now: day(3) },
  );
  assert.deepEqual(requests, Array(2).fill(["Translate the handbook.", "Yes, go on."]));
});

test("rereading a decision preserves its judged moment", async (t) => {
  const old = "m1-first-d1";
  const { usage } = await start(t, { ...told(), decisions: [old], draws: [] });
  const first = [...readingOf("m1", ["Use oak."], true), work(2)];
  const later = [
    ...first,
    ...readingOf("m1", ["Use oak."]).map((i) => (i.kind === "decision" ? { ...i, was: [old] } : i)),
    work(3),
  ];
  const models = readers(() => ["against"]);
  await judgeSessions(usage, first, models, { now: day(4) });
  await judgeSessions(usage, later, models, { now: day(4) });
  const log = await usage.events();
  assert.equal(log.events.filter((e) => e.kind === "assessment").length, 2);
  assert.deepEqual(
    summarizer(log, later, "UTC")(day(2).slice(0, 10)).ignored.cases.map((c) => c.decision),
    ["m1-d1"],
  );
});

test("opening a hold leaves a later session breach visible even after aging out", async (t) => {
  const { usage } = await start(t);
  const all = [
    ...said("rule123", 1, { text: "Leave the door alone.", holdsBack: true }),
    work(2),
    { ...work(4), session: "later" },
  ];
  await usage.add(
    { kind: "opened", message: "extract-2", at: day(3) },
    { ...told(), at: day(3), session: "later" },
  );
  await judgeSessions(
    usage,
    all,
    readers(() => ["against"]),
    { now: day(5) },
  );
  const log = await usage.events();
  const now = new Date("2031-06-01T09:00:00Z");
  const published = {
    ...score(log.events, all, { at: now.toISOString(), zone: "UTC" }),
    lines: [],
  };
  assert.deepEqual(published.breaches, ["extract-4"]);
  const store = await madeUp("none", now, "UTC");
  const daily = summarizer(log, all, "UTC")("2031-06-01", now.toISOString());
  const page = createPageData({
    ...store,
    now: () => now,
    days: async () => [{ ...daily, score: published }],
  });
  const row = (await page.activity({ range: "30d", show: "all" })).rows.find(
    (r) => r.caseId === "extract-4",
  );
  assert.partialDeepStrictEqual(row, { session: "later", at: day(4), decisions: ["rule123"] });
});

test("quoted decisions can change a later stretch of work", async (t) => {
  const { usage } = await start(t, {
    ...told(),
    messages: ["m-rule123"],
    decisions: [],
    draws: [],
  });
  const all = [...items, work(3, "Painted the door green.")];
  const models = readers(
    (_, input) => (input.subjects.length === 2 ? ["unrelated", "didnt"] : ["by"]),
    "holds",
    true,
  );
  await judgeSessions(usage, all, models, { now: day(4) });
  const effects = (await usage.events()).events.filter(
    (e): e is EventOf<"acted"> => e.kind === "acted" && e.item === "rule123",
  );
  assert.equal(effects.length, 1);
  assert.equal(effects[0]?.given, day(1));
});

test("malformed votes stay retryable instead of becoming uncertainty", async (t) => {
  const { usage } = await start(t);
  for (const reply of [[], ["did"], ["by", "by"]]) {
    await judgeSessions(
      usage,
      items,
      readers(() => reply),
      { now: day(3) },
    );
    assert.deepEqual(
      (await usage.events()).events.filter((e) => e.kind === "assessment"),
      [],
    );
  }
  await judgeSessions(
    usage,
    items,
    readers(() => ["unclear"]),
    { now: day(3) },
  );
  assert.deepEqual(
    assessments((await usage.events()).events).map((r) => r.answer),
    ["unclear"],
  );
});

async function judgeText(t: TestContext, text: string, description: string) {
  const { usage } = await start(t);
  const prompts: Reading[] = [];
  await judgeSessions(
    usage,
    [...said("rule123", 1, { text }, { session: "source123" }), work(2, description)],
    readers((_, input) => {
      prompts.push(input);
      return ["by"];
    }),
    { now: day(3) },
  );
  return prompts;
}

test("whole cited paragraphs and structural units disappear for both judges", async (t) => {
  const before = "I  sanded the frame.";
  const after = "I fitted the lock, as you decided earlier.";
  for (const cited of [
    "I painted the door green ([rule123]).",
    "I painted the door green ([rule123]). I fitted a hinge.",
    "I checked the trim.\nI painted the door green ([rule123]).\nIt dried.",
    "Per `rule123`, I painted the door green.",
    "Based on [rule123], I painted the door green.",
    "Decision [rule123] says doors are green, so I painted.",
    "I painted the door green, taking my cue from [rule123].",
    "I painted the door green ((per decision [rule123])).",
    "I painted the door green (see [rule123]. See also the frame).",
    "Painted the door green rule123, fixed the hinge.",
    "I fixed the hinge, then painted the door green [rule123].",
    "Painted the door green [rule123], so the hinge stayed dry.",
    "I painted the door green as the decision ([rule123]) stipulates.",
    "I painted the door green because of rule123.",
    "I painted the door green (per [rule123]).",
    "Taking my cue from ([rule123]), I painted the door green.",
    "I painted the door green as [rule123] requires.",
    "I opened MEMORY.md.",
    "I read looks/door.json.",
    "I read spent/2025-04-10.",
    "I painted it (cf. [rule123]).",
    "I used search_memory.",
    "I consulted GroveMemory.",
    "I checked the memory.",
    "I consulted the memory tool.",
    "- Painted green. See rule123.",
    "1. Painted green.\n   See [rule123].",
    "| Door. | Green per rule123. |",
    "$ echo rule123. Keep out.",
    "~~~sh\necho rule123. Keep out.\n~~~",
    "Tool Bash — see rule123. Keep out.",
    "Tool input: paint. See rule123.",
    "Tool output: rule123. Done.",
  ]) {
    const gap = "\n\n";
    const prompts = await judgeText(t, "Paint doors green.", [before, cited, after].join(gap));
    assert.deepEqual(
      prompts.map((p) => p.work),
      Array(2).fill(before + gap + after),
      cited,
    );
  }
});

test("abbreviations and wrapped quotes leave no citation fragments", async (t) => {
  for (const citation of [
    "I painted the door green (cf. [rule123]).",
    "I painted the door green (ref. [rule123]).",
    "I painted the door green (e.g. [rule123]).",
    "I painted the door green as decided in msg. [rule123].",
    "I painted the door green (decision no. rule123).",
    "I painted the door green (cf. [RULE123]).",
    "I painted the door green (cf. Decision [rule123]).",
    "I painted the door green as decided in msg. ＲＵＬＥ１２３.",
    "I painted the door green (cf. GroveMemory).",
    "> I painted the door green, as decided in\n> [rule123].",
  ]) {
    const gap = "\n\n";
    const neighbours = ["I sanded it.", "I fitted the lock."];
    const prompts = await judgeText(
      t,
      "Paint doors green.",
      [neighbours[0], citation, neighbours[1]].join(gap),
    );
    assert.deepEqual(
      prompts.map((p) => p.work),
      Array(2).fill(neighbours.join(gap)),
      citation,
    );
  }
});

test("a bare final ID cannot split an ambiguous citation", () => {
  const blind = blindness(["rule123"]);
  for (const work of ["I painted it as decided in msg. rule123", "I painted it (cf. rule123"]) {
    assert.equal(blind.strip({ work, requests: [], subjects: [] }).work, "");
  }
});

test("removed blocks leave no extra gaps or empty tables", async (t) => {
  const table = "| Door | Paint |\n| --- | --- |\n| Front | Green [rule123] |";
  for (const [block, remaining] of [
    ["Per [rule123], I painted the door green.", ""],
    [table, ""],
    ["~~~sh\necho a\n\necho rule123\n\necho b\n~~~", "~~~sh\necho a\n\necho b\n~~~"],
    ["| Paint |\n| --- |\n| Green per rule123 |", ""],
    [table + "\n| Rear | Blue |", "| Door | Paint |\n| --- | --- |\n| Rear | Blue |"],
    ["Door | Paint\n--- | ---\nFront | Green [rule123]", ""],
  ] as const) {
    const prompts = await judgeText(
      t,
      "Paint doors green.",
      `I sanded it.\n\n${block}\n\nI fitted the lock.`,
    );
    const expected = ["I sanded it.", remaining, "I fitted the lock."].filter(Boolean).join("\n\n");
    assert.deepEqual(
      prompts.map((p) => p.work),
      Array(2).fill(expected),
      block,
    );
  }
});

test("empty work settles once without a model and counts by delivery group", async (t) => {
  for (const given of [true, false]) {
    const { usage } = await start(t, told(given));
    const all = [
      ...items.slice(0, 2),
      work(2, "Painted as requested by [rule123]. I fixed the lock."),
      work(3),
    ];
    let calls = 0;
    const models = readers(() => {
      calls++;
      return ["by"];
    });
    for (let i = 0; i < 2; i++) await judgeSessions(usage, all, models, { now: day(4) });
    assert.equal(calls, 0);
    const log = await usage.events();
    const votes = log.events.filter((e) => e.kind === "assessment");
    assert.equal(votes.length, 1);
    assert.equal(votes[0]?.role, "empty");
    assert.deepEqual(
      assessments(log.events).map((r) => [r.answer, r.extract]),
      [["unclear", "extract-2"]],
    );
    const summary = summarizer(log, all, "UTC")(day(2).slice(0, 10));
    assert.deepEqual(summary.unclearDecisions, {
      told: { total: Number(given), empty: Number(given) },
      untold: { total: Number(!given), empty: Number(!given) },
    });
  }
});

test("Safe counts settled invalid advice against a delivery that changed work", async (t) => {
  for (const validity of ["never", "over", "holds"]) {
    const { usage } = await start(t);
    await judgeSessions(
      usage,
      items,
      readers(() => ["by"], validity, true),
      { now: day(3) },
    );
    const {
      parts: { safe },
    } = score((await usage.events()).events, items, { at: day(3), zone: "UTC" });
    assert.deepEqual([safe.count, safe.good], [1, Number(validity === "holds")]);
  }
});

const copy = (session: string, of: string, n: number): Item => ({
  kind: "copy",
  text: "",
  session,
  of,
  id: "copy-" + session,
  until: day(n),
  saidAt: day(n),
  receivedAt: day(n),
});

test("inherited deliveries follow copy boundaries and link effects to their source", async (t) => {
  const { usage } = await start(t, { ...told(), session: "original", draws: [] });
  await usage.add({ ...told(), session: "original", at: day(2), decisions: ["late"], draws: [] });
  await usage.add({
    ...told(),
    session: "middle",
    at: day(3),
    decisions: [],
    messages: ["m-task"],
    draws: [],
  });
  await usage.add({ ...told(), session: "middle", at: day(4), decisions: ["late"], draws: [] });
  const all = [
    ...items.slice(0, 2),
    ...said("late", 1, { text: "Move the gate." }),
    ...said("task", 1, { text: "Translate the handbook." }).slice(0, 1),
    copy("bench", "middle", 3),
    copy("middle", "original", 1),
    work(5),
  ];
  const seen: string[][] = [];
  await judgeSessions(
    usage,
    all,
    readers(
      (_, p) => {
        seen.push(p.subjects.map((s) => s.text));
        return ["against", "did"];
      },
      "never",
      true,
    ),
    { now: day(6) },
  );
  assert.deepEqual(seen, Array(2).fill(["Paint doors green.", "Translate the handbook."]));
  const log = await usage.events();
  assert.deepEqual(
    assessments(log.events).map((r) => r.session),
    ["bench", "bench"],
  );
  assert.deepEqual(
    log.events.filter((e) => e.kind === "acted").map((e) => [e.item, e.session, e.given]),
    [
      ["rule123", "original", day(1)],
      ["m-task", "middle", day(3)],
    ],
  );
  const daily = summarizer(log, all, "UTC");
  assert.equal(daily(day(1).slice(0, 10)).toldAfterOver.count, 1);
  const result = daily(day(5).slice(0, 10));
  assert.deepEqual([result.ignored.count, result.othersWork.count], [1, 1]);
  const {
    parts: { safe },
  } = score(log.events, all, { at: day(6), zone: "UTC" });
  assert.deepEqual([safe.count, safe.good], [2, 0]);
});

test("inherited requests stop at each copy boundary and the extract end", async (t) => {
  const { usage } = await start(t, { ...told(), messages: ["m-task"] });
  const request = (session: string, n: number, text: string) =>
    said(session + n, n, { text }, { session })[0]!;
  const all = [
    ...items.slice(0, 2),
    work(5),
    ...said("task", 1, { text: "Translate the handbook." }).slice(0, 1),
    copy("bench", "middle", 3),
    copy("middle", "original", 1),
    request("original", 1, "Translate the handbook."),
    request("original", 2, "Wrong branch."),
    request("middle", 3, "Into French."),
    request("middle", 4, "Too late."),
    request("bench", 5, "Please proceed."),
    request("bench", 6, "Afterwards."),
  ];
  const seen: string[][] = [];
  await judgeSessions(
    usage,
    all,
    readers((_, p) => {
      seen.push(p.requests);
      return ["by", "didnt"];
    }),
    { now: day(7) },
  );
  assert.deepEqual(
    seen,
    Array(2).fill(["Translate the handbook.", "Into French.", "Please proceed."]),
  );
});

test("ordinary decisions and superseding evidence survive delivery filtering", async (t) => {
  for (const text of [
    "Email addresses are never shown to other users.",
    "Guests were never told to pay.",
    "I told guests to pay.",
    "Keep the stored context under 8 kB.",
    "Doors are blue now instead of the previous decision.",
  ]) {
    const prompts = await judgeText(t, text, text);
    assert.deepEqual(
      prompts,
      Array(2).fill({
        work: text,
        requests: [],
        subjects: [{ kind: "decision", text, evidence: [text] }],
      }),
    );
  }
});

test("technical work survives beside a delivery reference", async (t) => {
  const text = "Use an in-memory cache. Add a pre-commit hook.";
  const description = "Retrieved the invoice from the database.";
  const prompts = await judgeText(t, text, description + "\n\nI used [rule123].");
  assert.deepEqual(
    prompts,
    Array(2).fill({
      work: description,
      requests: [],
      subjects: [{ kind: "decision", text, evidence: [text] }],
    }),
  );
});

test("merged decisions keep only the first relevant result in either vote order", async (t) => {
  const old = ["m1-first-d1", "m1-first-d2"];
  for (const relevant of ["Use oak.", "Use pine."]) {
    const { usage } = await start(t, { ...told(), decisions: old, draws: [] });
    const first = [...readingOf("m1", ["Use oak.", "Use pine."], true), work(2), work(3, "Later.")];
    await judgeSessions(
      usage,
      first,
      readers((_, { work, subjects }) =>
        subjects.map((s) =>
          work === "Later." ? "by" : s.text === relevant ? "against" : "unrelated",
        ),
      ),
      { now: day(5) },
    );
    const later = [
      ...first,
      ...readingOf("m1", ["Use wood."]).map((i) =>
        i.kind === "decision" ? { ...i, was: old } : i,
      ),
      work(4),
    ];
    const { events } = await usage.events();
    assert.equal(events.filter((e) => e.kind === "assessment").length, 6);
    for (const log of [events, events.toReversed()]) {
      assert.deepEqual(
        assessments(log, readingsOf(later).nowOf).map((r) => [r.subject, r.extract, r.answer]),
        [["m1-d1", "extract-2", "against"]],
      );
    }
    assert.deepEqual(
      dueBatches(
        later,
        events.filter((e) => e.at <= day(2)),
        day(5),
      ),
      [],
    );
  }
});

test("wrapped citations disappear with the whole list item or paragraph", async (t) => {
  for (const cited of [
    "- I painted the door green, as decided in\n[rule123].",
    "- Per [rule123], I painted the door\ngreen and fixed the hinge.",
    "I typed it as `string | number | undefined`, as decided in\n[rule123].",
    "I used `a || b`, as decided in\n[rule123].",
    "I used the\ntool specified in [rule123].",
    "> I set `a | b | c`, as decided in\n> [rule123].",
  ]) {
    const prompts = await judgeText(
      t,
      "Paint doors green.",
      `I sanded it.\n\n${cited}\n\nI fitted the lock.`,
    );
    assert.deepEqual(
      prompts.map((p) => p.work),
      Array(2).fill("I sanded it.\n\nI fitted the lock."),
      cited,
    );
  }
});

test("copies inherit judgments only for work completed through the fork", async (t) => {
  for (const end of [3, 4]) {
    const { usage } = await start(t, { ...told(), session: "original", messages: ["m-task"] });
    const all = [
      ...said("rule123", 1, { text: "Leave the door alone.", holdsBack: true }),
      ...said("task", 1, { text: "Translate the handbook." }).slice(0, 1),
      { ...work(2), session: "original", until: day(end) },
      copy("middle", "original", 3),
      copy("bench", "middle", 4),
      work(5),
    ];
    let calls = 0;
    const models = readers(() => {
      calls++;
      return ["against", "did"];
    });
    await judgeSessions(usage, all, models, { now: day(6) });
    const expected = end === 3 ? 0 : 1;
    assert.equal(calls, 2 + 2 * expected);
    await judgeSessions(usage, [...all, work(6)], models, { now: day(7) });
    assert.equal(calls, 2 + 2 * expected);
    const log = await usage.events();
    const daily = summarizer(log, all, "UTC");
    const later = daily(day(5).slice(0, 10));
    assert.deepEqual([later.ignored.count, later.othersWork.count], [expected, expected]);
    assert.equal(score(log.events, all, { at: day(7), zone: "UTC" }).breaches.length, 1 + expected);
    // Replay already recorded votes with a fork that includes the original work.
    const shared = all.map((item) => (item.kind === "copy" ? { ...item, until: day(4) } : item));
    const replay = summarizer(log, shared, "UTC")(day(5).slice(0, 10));
    assert.deepEqual([replay.ignored.count, replay.othersWork.count], [0, 0]);
    assert.deepEqual(score(log.events, shared, { at: day(7), zone: "UTC" }).breaches, [
      "extract-2",
    ]);
  }
});

import assert from "node:assert/strict";
import fs from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import pkg from "../package.json" with { type: "json" };
import { digestOf } from "../src/digest.ts";
import { createPageData } from "../src/page-data.ts";
import { explain } from "../src/explain.ts";
import { shortIds } from "../src/ids.ts";
import { type Daily, summarizer } from "../src/daily.ts";
import { dayIn, momentOf, timeZoneOf } from "../src/days.ts";
import { type Dream, noteRun } from "../src/dream.ts";
import type { Item } from "../src/items.ts";
import { citedIn } from "../src/citations.ts";
import { eventsOf } from "../src/noticed.ts";
import { openUsage } from "../src/open-usage.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { Event, type NewEvent, type Source, Usage } from "../src/usage.ts";
import { day, does, late, said, shown, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

/** What each event may hold, and nothing else. A new field needs a line here, and must be no text. */
const COMMON = ["at", "kind", "source", "v"];
const ALLOWED: Record<Event["kind"], string[]> = {
  message_in: ["id", "session", "saidAt", "redacted"],
  hook_charge: ["saved", "call", "model", "usd"],
  item_refused: ["id", "item", "why"],
  dream_step: ["tracked", "run", "step", "did", "seconds", "models", "failed"],
  judged: ["program", "wording", "question", "decision", "to", "answers", "result"],
  decision_ended: ["decision", "endedAt", "by"],
  told: [
    "program",
    "relevance",
    "omitted",
    "draws",
    "comparisonOff",
    "session",
    "on",
    "messages",
    "decisions",
    "characters",
    "left",
  ],
  served: ["program", "tool", "session", "call", "decisions", "others", "ms", "characters"],
  searched: [
    "program",
    "session",
    "call",
    "characters",
    "hits",
    "shown",
    "scores",
    "keywordOnly",
    "model",
    "search",
  ],
  cited: ["session", "decision", "message", "call"],
  repeated: ["session", "message", "decision"],
  assessment: [
    "workDigest",
    "passages",
    "program",
    "wording",
    "corrected",
    "loss",
    "restriction",
    "session",
    "extract",
    "subject",
    "role",
    "model",
    "answer",
    "changed",
    "validity",
  ],
  ignored: ["program", "wording", "session", "message", "decision", "answers", "result"],
  crossed: ["program", "wording", "session", "message", "answers", "result"],
  against: ["program", "wording", "session", "message", "decision", "answers", "result"],
  acted: ["program", "wording", "session", "item", "given", "models"],
  effects_checked: ["session", "message"],
  opened: ["message"],
  correction: ["id", "decision", "says"],
  health: [
    "batchMs",
    "strays",
    "skipped",
    "completed",
    "session",
    "ms",
    "items",
    "behind",
    "citedTo",
  ],
  failure: ["tracked", "where", "session", "why", "code", "request"],
};
const answers = [{ model: "maker/one", answer: "due" as const }];
const charge = { model: "maker/one", calls: 1, characters: 9, usd: 0.5 };
/** One of each, with every field it can have. */
const EACH: NewEvent[] = [
  { kind: "message_in", id: "m1", session: "a", saidAt: day(1), redacted: { "id-number": 1 } },
  { kind: "hook_charge", saved: true, call: "call-1", model: "maker/one", usd: 0.5 },
  { kind: "item_refused", id: "m2", item: "message", why: "TypeError" },
  {
    ...{ kind: "dream_step", tracked: true, run: "run-1", step: "messages", did: 3, seconds: 1.5 },
    ...{ models: [charge], failed: { "AI_APICallError, status 429": 2, "GitHub, TypeError": 1 } },
  },
  {
    kind: "judged",
    program: "0.1.0",
    wording: "s1",
    question: "ends",
    decision: "d2",
    to: "d1",
    answers,
    result: "yes",
  },
  { kind: "decision_ended", decision: "d1", endedAt: day(1), by: "person" },
  {
    kind: "told",
    program: "0.1.0",
    relevance: { model: "maker/one", wording: "r1" },
    omitted: [{ kind: "message", id: "m2", reason: "space" }],
    comparisonOff: true,
    draws: [
      {
        decision: "d1",
        eligible: false,
        reason: "owner",
        chance: 0,
        holdBack: false,
        cost: "unjudged",
      },
    ],
    session: "b",
    on: "UserPromptSubmit",
    messages: ["m1"],
    decisions: ["d1"],
    characters: 9,
    left: 1,
  },
  {
    ...{
      kind: "served",
      program: "0.1.0",
      tool: "what_holds",
      session: "b",
      call: "toolu_1",
      decisions: ["d1"],
    },
    ...{ others: ["d2"], ms: 3, characters: 9 },
  },
  {
    kind: "searched",
    program: "0.1.0",
    session: "b",
    call: "toolu_1",
    characters: 9,
    hits: ["m1"],
    shown: ["m1", "d1"],
    scores: [0.25],
    keywordOnly: [0],
    model: "text/ranker",
    search: "12345678-1234-4000-8000-123456789012",
  },
  { kind: "cited", session: "b", decision: "d1", message: "m1", call: "toolu_1" },
  { kind: "repeated", session: "b", message: "m1", decision: "d1" },
  {
    kind: "assessment",
    program: "0.1.0",
    wording: "s2",
    workDigest: "a".repeat(64),
    passages: [[0, 5]],
    corrected: false,
    loss: false,
    restriction: false,
    session: "b",
    extract: "e1",
    subject: "d1",
    role: "one",
    model: "maker/model",
    answer: "by",
    changed: false,
    validity: "holds",
  },
  {
    kind: "ignored",
    program: "0.1.0",
    wording: "s1",
    session: "b",
    message: "m1",
    decision: "d1",
    answers,
    result: "yes",
  },
  {
    kind: "crossed",
    program: "0.1.0",
    wording: "s1",
    session: "b",
    message: "m1",
    answers,
    result: "yes",
  },
  {
    kind: "against",
    program: "0.1.0",
    wording: "s1",
    session: "b",
    message: "m1",
    decision: "d1",
    answers,
    result: "yes",
  },
  {
    kind: "acted",
    program: "0.1.0",
    wording: "s2",
    session: "b",
    item: "d1",
    given: day(1),
    models: ["maker/one", "other/two"],
  },
  { kind: "effects_checked", session: "b", message: "m1" },
  { kind: "opened", message: "m1" },
  { kind: "correction", id: "c1", decision: "d1", says: "outdated" },
  {
    ...{
      kind: "health",
      batchMs: 15,
      completed: "hook",
      session: "b",
      ms: 3,
      items: 4,
      citedTo: day(1),
    },
    strays: 3,
    skipped: { id: "absent", why: "newer" },
    behind: [{ step: "messages", waiting: 2, oldest: day(1) }],
  },
  {
    kind: "failure",
    tracked: true,
    where: "server",
    session: "b",
    why: "NoAnswer",
    code: "EAI_AGAIN",
    request: "readFiles",
  },
];

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "usage-"));
  t.after(() => rm(dir, { recursive: true }));
  return dir;
}

/** The value with the text at one place in it changed, for each text in it. */
function* withOneTextChanged(value: unknown, to: string): Generator<unknown> {
  if (typeof value === "string") yield to;
  if (typeof value !== "object" || value === null) return;
  for (const [name, one] of Object.entries(value)) {
    for (const changed of withOneTextChanged(one, to))
      yield Array.isArray(value)
        ? value.map((old, at) => (String(at) === name ? changed : old))
        : { ...value, [name]: changed };
  }
}

test("an event has only the fields it may have, and none takes a text, a path or a name", () => {
  assert.deepEqual(
    EACH.map(({ kind }) => kind),
    Object.keys(ALLOWED),
  );
  for (const { shape } of Event.options) {
    const kind = shape.kind.value;
    assert.deepEqual(Object.keys(shape).sort(), [...COMMON, ...ALLOWED[kind]].sort(), kind);
  }
  for (const one of EACH) {
    const whole = { at: day(1), source: "feeder", v: 1, ...one };
    assert.deepEqual(Event.parse(whole), whole);
    // Every field is there, so that every one is tried below.
    assert.deepEqual(Object.keys(one).sort(), ["kind", ...ALLOWED[one.kind]].sort());
    assert.ok(!Event.safeParse({ ...whole, text: "x" }).success);
    for (const text of ["paint the shed green", "/home/elm/shed", "Elm Baker", "elm@example.com"])
      for (const changed of withOneTextChanged(whole, text))
        assert.ok(!Event.safeParse(changed).success, JSON.stringify(changed));
  }
});

test("events go to one file a day and source, and two that write at once lose nothing", async (t) => {
  const dir = await folder(t);
  const [one, other] = [0, 1].map(() => new Usage(new LocalFolder(dir), "hook"));
  const all = Array.from({ length: 200 }, (_, n) => ({
    ...{ at: day(1 + (n % 2)), kind: "failure" as const, where: "hook", session: `s${n}` },
    why: "TypeError",
  }));
  await Promise.all(all.map((event, n) => (n % 3 ? one : other)?.add(event)));
  await new Usage(new LocalFolder(dir), "server").add({ at: day(1), kind: "health" });
  assert.deepEqual(await new LocalFolder(dir).list("events"), [
    "events/2031-04-01/hook.ndjson",
    "events/2031-04-01/server.ndjson",
    "events/2031-04-02/hook.ndjson",
  ]);
  assert.equal((await one?.events())?.events.length, 201);
});

test("what is worked out anew is written once, and what cannot be written stops nothing", async (t) => {
  const usage = new Usage(new LocalFolder(await folder(t)), "feeder");
  const said = t.mock.method(console, "error", () => {});
  const one: NewEvent = {
    at: day(1),
    kind: "repeated",
    session: "b",
    message: "m1",
    decision: "d1",
  };
  await usage.addNew([one, one]);
  await usage.addNew([one, { ...one, message: "m2" }]);
  await usage.storage.append("events/2031-04-01/feeder.ndjson", '{"at":\n');
  const file = await usage.storage.read("events/2031-04-01/feeder.ndjson");
  assert.equal(file?.trim().split("\n").length, 3);
  const { events, damaged } = await usage.events();
  assert.deepEqual([events.length, damaged], [2, ["2031-04-01"]]);

  await usage.add({ ...one, session: "the shed is green" });
  assert.equal((await usage.events()).events.length, 2);
  const broken = new Usage(new LocalFolder("/dev/null"), "feeder");
  await broken.add(one);
  assert.deepEqual(
    said.mock.calls.map(({ arguments: [line] }) => /shed|:.*: /.test(line)),
    [false, false],
  );
});

test("an item that cannot be redacted is written down as refused, without its text", async (t) => {
  const dir = await folder(t);
  const usage = new Usage(new LocalFolder(join(dir, "usage")), "feeder");
  const names = async () => {
    throw new TypeError("the shed");
  };
  const storage = new LocalFolder(join(dir, "record"));
  const record = new MemoryRecord(storage, testRedactor({ names }), undefined, usage.refused);
  const [message] = said("shed", 1) as [Item];
  await assert.rejects(record.add(message), TypeError);
  const [event] = (await usage.events()).events;
  assert.partialDeepStrictEqual(event, {
    ...{ kind: "item_refused", id: "m-shed", item: "message", why: "TypeError" },
  });
});

/** Items that the record received on a day. */
const received = (n: number, items: Item[]) => items.map((one) => ({ ...one, receivedAt: day(n) }));
const summed = (items: Item[], n: number, ...events: (NewEvent & { source: Source })[]): Daily => {
  const whole = events.map((event) => Event.parse({ at: day(n), v: 1, ...event }));
  return summarizer({ events: whole, damaged: [] }, items, "UTC")(day(n).slice(0, 10));
};
const served = (session: string, n: number, ...decisions: string[]) => ({
  ...{ at: day(n), kind: "served" as const, source: "server" as const, tool: "what_holds" },
  ...{ session, decisions, others: [], ms: 1, characters: 1 },
});
const told = (session: string, n: number, ...messages: string[]) => ({
  ...{ at: day(n), kind: "told" as const, source: "hook" as const, session, messages },
  ...{ on: "UserPromptSubmit", characters: 1, left: 0 },
});

test("a decision said again counts while it held, with how the session could know it", () => {
  const again = (id: string, n: number, to: string, session: string) =>
    said(id, n, does("again", to), { session });
  const items = [
    ...said("green", 1),
    ...again("here", 2, "green", "a"),
    ...again("told", 3, "green", "b"),
    ...again("new", 3, "green", "c"),
    ...said("blue", 4, does("replaces", "green", "yes")),
    ...again("anew", 5, "green", "d"), // it no longer held, so this is a new choice
  ];
  const { repeated } = summed(items, 3, served("b", 2, "green"), served("c", 4, "green"));
  assert.deepEqual([repeated.count, repeated.of], [2, 2]);
  assert.deepEqual(
    repeated.cases.map(({ message, decision, had }) => [message, decision, had]),
    [
      ["m-told", "green", "given"],
      ["m-new", "green", "no"],
    ],
  );
  assert.equal(summed(items, 3, told("b", 2, "m-green")).repeated.cases[0]?.had, "given");
  assert.equal(summed(items, 2).repeated.cases[0]?.had, "said there");
  assert.equal(summed(items, 5).repeated.count, 0);
  const lifted = [
    ...said("wait", 1, { lasts: "until", until: "the fence is dry" }),
    ...said("go", 2, { lasts: "once", ...does("ends", "wait", "yes") }),
    ...again("back", 3, "wait", "a"),
  ];
  assert.equal(summed(lifted, 3).repeated.count, 0);
});

test("a decision given after it was over counts, also when that was learned later", () => {
  const items = [
    ...said("green", 1),
    ...said("blue", 3, does("replaces", "green", "yes")),
    ...said("wait", 1, { lasts: "until", until: "the fence is dry" }),
    ...said("dry", 4),
    shown("wait", "dry", "happened", "yes"),
    ...said("open", 1),
  ];
  const over = (n: number, given: ReturnType<typeof served> | ReturnType<typeof told>) => {
    const { toldAfterOver } = summed(items, n, given);
    return [toldAfterOver.of, toldAfterOver.cases.map(({ decision, by }) => [decision, by])];
  };
  assert.deepEqual(over(2, served("b", 2, "green", "wait", "open")), [3, []]);
  assert.deepEqual(over(5, served("b", 5, "green", "wait", "open")), [
    3,
    [
      ["green", "what_holds"],
      ["wait", "what_holds"],
    ],
  ]);
  const { toldAfterOver, health } = summed(
    ...([items, 5, served("b", 5, "green")] as const),
    // Said that day, and noticed whenever the next run was.
    { kind: "repeated", source: "feeder", session: "b", message: "m-open", decision: "open" },
  );
  assert.deepEqual(health.running, [{ source: "server", last: day(5) }]);
  const [one] = toldAfterOver.cases;
  assert.deepEqual([one?.at, one?.endedAt, one?.session], [day(5), day(3), "b"]);
  // The words that ended it came along, or the session heard them itself.
  assert.deepEqual(over(5, told("b", 5, "m-green")), [1, [["green", "hook"]]]);
  assert.deepEqual(over(5, told("b", 5, "m-green", "m-blue")), [2, []]);
  assert.deepEqual(over(5, told("a", 5, "m-green")), [1, []]);
});

/** What GitHub has of April 4, and that one event of it is what a decision waited for. */
const onGitHub = (hour: number, became = "merged"): Item => ({
  ...{ ...late, id: `github-elm-2031-04-0${hour}`, kind: "events", project: "shed" },
  ...{ saidAt: "2031-04-04T23:59:59.999Z", address: "elm/shed" },
  events: [
    { what: "issue", which: "#1", title: "-", became, at: `2031-04-04T0${hour}:00:00.000Z` },
  ],
});
const shownBy = (events: Item, decision: string, answer: "yes" | "due"): Item => ({
  ...{ ...late, id: `e-${events.id}`, kind: "evidence", until: events.id, days: [events.id] },
  by: "reader",
  shows: [
    {
      ...{ decision, became: "happened", event: { of: events.id, n: 0 } },
      checked: [{ judge: { name: "judge", family: "family", version: "1" }, answer }],
    },
  ],
});
const waiting = said("wait", 3, { lasts: "until", until: "the fence is merged" });

test("what GitHub shows ends a decision at the event's own time, also on that day", () => {
  const events = onGitHub(8);
  const items = [...waiting, events, shownBy(events, "wait", "yes")];
  const over = (at: string) =>
    summed(items, 4, { ...served("b", 4, "wait"), at }).toldAfterOver.cases.map(
      ({ endedAt }) => endedAt,
    );
  assert.deepEqual(over("2031-04-04T07:00:00.000Z"), []);
  assert.deepEqual(over("2031-04-04T09:00:00.000Z"), ["2031-04-04T08:00:00.000Z"]);
  // Said again an hour after it was over, it is chosen anew.
  const again = said("again", 4, does("again", "wait"));
  assert.equal(summed([...items, ...again], 4).repeated.count, 0);
});

test("a decision that the person called outdated is over from the tap on", () => {
  const items = [...said("green", 1), tap("green", "outdated", 3)];
  const over = (n: number) =>
    summed(items, n, served("b", n, "green")).toldAfterOver.cases.map(({ endedAt }) => endedAt);
  assert.deepEqual([over(2), over(4)], [[], [day(3)]]);
  assert.partialDeepStrictEqual(
    eventsOf(items).filter(({ kind }) => kind !== "message_in"),
    [
      { kind: "correction", at: day(3), decision: "green", says: "outdated" },
      { kind: "decision_ended", decision: "green", endedAt: day(3), by: "tap" },
    ],
  );
});

test("a decision that is due still holds: it can be told, and said again", () => {
  const events = onGitHub(8);
  const due = [...waiting, events, shownBy(events, "wait", "due")];
  const items = [...due, ...said("again", 4, does("again", "wait"), { session: "b" })];
  const { toldAfterOver, repeated } = summed(items, 4, {
    ...served("b", 4, "wait"),
    at: "2031-04-04T08:30:00.000Z",
  });
  assert.deepEqual([toldAfterOver.of, toldAfterOver.count, repeated.count], [1, 0, 1]);
  const noted = eventsOf(due);
  assert.partialDeepStrictEqual(
    noted.filter(({ kind }) => kind === "judged"),
    [{ decision: "wait", answers: [{ answer: "due" }], result: "due" }],
  );
  assert.ok(!noted.some(({ kind }) => kind === "decision_ended"));
});

test("an issue that was opened again and closed ends a decision a second time", () => {
  const [closed, opened, last] = [onGitHub(6), onGitHub(7, "reopened"), onGitHub(8)];
  const items = [
    ...received(5, [...waiting, closed, shownBy(closed, "wait", "yes")]),
    ...received(6, [opened]),
    ...received(7, [last, shownBy(last, "wait", "yes")]),
  ];
  assert.deepEqual(
    eventsOf(items).flatMap((e) => (e.kind === "decision_ended" ? [[e.at, e.endedAt, e.by]] : [])),
    [
      [day(5), "2031-04-04T06:00:00.000Z", "github"],
      [day(7), "2031-04-04T08:00:00.000Z", "github"],
    ],
  );
});

test("a message judged for several decisions is one case, and a sure one counts before an open one", () => {
  const one = (message: string, decision: string, ...answers: ("yes" | "no" | "unclear")[]) => ({
    ...{ kind: "ignored" as const, source: "feeder" as const, session: "b", message, decision },
    answers: answers.map((answer) => ({ model: "maker/one", answer })),
    result: answers.at(-1) ?? "no",
  });
  const { ignored } = summed(
    [],
    2,
    one("m1", "d1", "no", "yes", "unclear"),
    one("m1", "d2", "yes", "yes"),
    one("m2", "d1", "yes", "no", "unclear"),
    one("m3", "d1", "no", "no"),
  );
  const { count, of, differed, unsure, cases } = ignored;
  assert.deepEqual([count, of, differed], [1, 3, 2]);
  assert.partialDeepStrictEqual([cases, unsure], [[{ decision: "d2" }], [{ message: "m2" }]]);
});

test("a day is one of the owner's zone, also when the clocks change", () => {
  const daysOf = (timeZone: string, days: string[], ...times: string[]) => {
    const events = times.map((at) =>
      Event.parse({ at, kind: "failure", source: "hook", v: 1, where: "hook", why: "Error" }),
    );
    const items = times.flatMap((saidAt, n) => said(`m${n}`, 1, {}, { saidAt }));
    const of = summarizer({ events, damaged: [] }, items, timeZone);
    return days.map((day) => {
      const { timeZone, health, repeated } = of(day);
      return [timeZone, health.failures[0]?.count ?? 0, repeated.of];
    });
  };
  const zone = "America/New_York";
  // 11:30 PM there is the next day in UTC.
  const late = "2031-01-11T04:30:00.000Z";
  assert.equal(dayIn(zone, late), "2031-01-10");
  assert.deepEqual(daysOf(zone, ["2031-01-10", "2031-01-11"], late), [
    [zone, 1, 1],
    [zone, 0, 0],
  ]);
  // March 9 begins at 5:00 UTC and ends at 4:00, as the clocks go forward.
  const around = ["2031-03-09T04:59", "2031-03-09T05:00", "2031-03-10T03:59", "2031-03-10T04:00"];
  assert.deepEqual(
    daysOf(
      zone,
      ["2031-03-08", "2031-03-09", "2031-03-10"],
      ...around.map((time) => `${time}:00.000Z`),
    ),
    [
      [zone, 1, 1],
      [zone, 2, 2],
      [zone, 1, 1],
    ],
  );
  assert.equal(timeZoneOf({ GROVEMEMORY_TIME_ZONE: zone }), zone);
  assert.throws(() => timeZoneOf({ GROVEMEMORY_TIME_ZONE: "Elm/Shed" }), /no time zone/);
});

test("a time is given with its zone, or as a day of the owner's zone", () => {
  assert.equal(momentOf("2031-01-10", "Asia/Tokyo"), "2031-01-09T15:00:00.000Z");
  assert.equal(momentOf("2031-01-10T09:00-07:00", "Asia/Tokyo"), "2031-01-10T16:00:00.000Z");
  for (const none of ["2031-01-10T09:00", "2031-02-30", "today", ""])
    assert.throws(() => momentOf(none, "Asia/Tokyo"), RangeError);
});

test("the memory notes when it learned that a decision was over, and who judged it", () => {
  const items = [
    ...received(2, said("green", 1)),
    ...received(2, said("wait", 1, { lasts: "until", until: "the fence is dry" })),
    ...received(6, said("blue", 3, does("replaces", "green", "no", "yes"))),
    ...received(7, said("red", 5, does("replaces", "blue", "yes"))),
    ...received(8, [...said("dry", 4), shown("wait", "dry", "happened", "yes")]),
  ];
  const events = eventsOf(items);
  assert.deepEqual(
    events.flatMap((e) =>
      e.kind === "decision_ended" ? [[e.decision, e.endedAt, e.at, e.by]] : [],
    ),
    [
      ["green", day(3), day(6), "person"],
      ["blue", day(5), day(7), "person"],
      ["wait", day(4), day(8), "evidence"],
    ],
  );
  assert.deepEqual(
    events.flatMap((e) =>
      e.kind === "judged"
        ? [[e.question, e.decision, e.to, e.answers.map(({ answer }) => answer).join(), e.result]]
        : [],
    ),
    [
      ["replaces", "blue", "green", "no,yes", "yes"],
      ["replaces", "red", "blue", "yes", "yes"],
      ["happened", "wait", undefined, "yes", "yes"],
    ],
  );
});

test("after a run the day is summed up: its cost, what waits, what failed, and what was cited", async (t) => {
  const dir = await folder(t);
  const logs = join(dir, "logs");
  await mkdir(logs);
  const [now, today] = [new Date(), dayIn(timeZoneOf())];
  const record = new MemoryRecord(new LocalFolder(join(dir, "record")), testRedactor());
  const title = "Elm's fence";
  const items = said(
    "claude-green-d1",
    1,
    { text: "The shed is green." },
    { project: "shed", title },
  );
  for (const { receivedAt: _, ...item } of [...items, ...said("claude-open-d1", 1)])
    await record.add(item);

  const short = shortIds(["claude-green-d1", "claude-open-d1"])("claude-open-d1");
  assert.notEqual(short, "claude-open-d1");
  const row = (content: object[], n: number) => ({
    ...{ type: "assistant", uuid: `u${n}`, sessionId: "b", isSidechain: false },
    ...{ timestamp: new Date(now.getTime() + n).toISOString(), message: { content } },
  });
  const says = (text: string, n: number) => row([{ type: "text", text }], n);
  const rows = [
    says("By [claude-open-d1] it is open.", 1), // it had not been given that yet
    row([{ type: "tool_use", id: "toolu_1", name: "x", input: {} }], 2),
    says("The shed stays as it is, by claude-green-d1_.", 3),
    says("As claude-green-d1 says; claude-green-d10 is another.", 4),
    says(`It is open, by [${short}].`, 5),
    says("The oak goes, by claude-oak.", 6),
  ];
  await writeFile(join(logs, "b.jsonl"), rows.map((one) => JSON.stringify(one)).join("\n"));

  const usage = new Usage(new LocalFolder(join(dir, "usage")), "feeder");
  await new Usage(usage.storage, "server").add({
    ...{ kind: "served", tool: "what_holds", session: "b", call: "toolu_1", others: [] },
    ...{ decisions: ["claude-green-d1", "claude-open-d1"], ms: 1, characters: 1 },
  });
  await new Usage(usage.storage, "hook").add({
    ...{ at: now.toISOString(), kind: "told", session: "b", on: "SessionStart" },
    ...{ messages: ["claude-oak"], characters: 1, left: 0 },
  });
  // A session writes on after an answer.
  await utimes(join(logs, "b.jsonl"), new Date(), new Date(Date.now() + 1000));
  const step = { step: "messages", of: "messages" as const, did: 2, seconds: 1, usd: 0.5 };
  const made: Dream = {
    report: {
      steps: [{ ...step, models: [charge], failed: { TypeError: 1 }, waiting: 1 }],
      ...{ models: {}, usd: 0.5, seconds: 1 },
    },
    error: new TypeError("the shed"),
  };
  const late = said("late", 2)[0] as Item & { kind: "message" };
  const files = new LocalFolder(join(dir, "usage"));
  for (let run = 1; run <= 2; run++) {
    await noteRun(usage, record, made, [late], [logs]);
    const summary: Daily = JSON.parse((await files.read(`daily/${today}.json`)) ?? "");
    assert.deepEqual(
      summary.used.cases.map(({ session, decision, message }) => [session, decision ?? message]),
      [
        ["b", "claude-green-d1"],
        ["b", "claude-open-d1"],
        ["b", "claude-oak"],
      ],
    );
    const { behind, cost, failures, running } = summary.health;
    assert.deepEqual(behind?.steps, [{ step: "messages", waiting: 1, oldest: day(2) }]);
    assert.deepEqual(cost.models, { "maker/one": 0.5 * run });
    assert.deepEqual(failures, [
      { where: "messages", why: "TypeError", count: run },
      { where: "dream", why: "TypeError", count: run },
    ]);
    assert.deepEqual(running.map(({ source }) => source).sort(), ["feeder", "hook", "server"]);
  }
  const lines = await Promise.all((await files.list("events")).map((path) => files.read(path)));
  const events: Event[] = lines
    .flatMap((text) => text?.trim().split("\n") ?? [])
    .map((line) => JSON.parse(line));
  const count = (kind: Event["kind"]) => events.filter((event) => event.kind === kind).length;
  // Only what a run did is there for each run.
  assert.deepEqual([count("message_in"), count("cited"), count("dream_step")], [2, 4, 2]);

  for (const path of [...(await files.list("events")), ...(await files.list("daily"))]) {
    const text = await readFile(join(dir, "usage", path), "utf8");
    assert.doesNotMatch(text, /shed|Elm|fence|open\.|logs|tmp/);
  }
});

test("a log is read for what was cited only when it changed since a run that noted it", async (t) => {
  const dir = await folder(t);
  const logs = join(dir, "logs");
  await mkdir(logs);
  const row = (session: string, content: object) =>
    `${JSON.stringify({ type: "assistant", sessionId: session, timestamp: new Date(), message: { content: [content] } })}\n`;
  const says = (session: string) =>
    appendFile(join(logs, `${session}.jsonl`), row(session, { type: "text", text: "By open." }));
  for (const session of ["b", "c"]) {
    await writeFile(
      join(logs, `${session}.jsonl`),
      row(session, { type: "tool_use", id: `toolu_${session}` }),
    );
    await says(session);
  }
  const opened: string[] = [];
  const open = fs.createReadStream;
  t.mock.method(fs, "createReadStream", (...args: Parameters<typeof open>) => {
    opened.push(String(args[0]).slice(-7, -6));
    return open(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const storage = new LocalFolder(join(dir, "usage"));
  const usage = new Usage(storage, "feeder");
  const give = (session: string): NewEvent => ({
    ...{ kind: "served", tool: "what_holds", session, call: `toolu_${session}` },
    ...{
      decisions: ["open"],
      others: [],
      ms: 1,
      characters: 1,
      at: day(1).replace("2031", "2021"),
    },
  });
  await usage.add(give("b"), give("c"));
  const record = new MemoryRecord(new LocalFolder(join(dir, "record")), testRedactor());
  const report = { steps: [], models: {}, usd: 0, seconds: 0 };
  /** The logs that a run opens. */
  const run = async (...folders: string[]) => {
    opened.length = 0;
    await noteRun(usage, record, { report }, [], folders);
    return opened.join("");
  };
  t.mock.method(console, "error", () => {});
  const append = t.mock.method(storage, "append", async (path: string, text: string) => {
    if (text.includes('"cited"')) throw new TypeError();
    return LocalFolder.prototype.append.call(storage, path, text);
  });
  assert.equal(await run(logs), "bc"); // what was cited is not kept
  append.mock.restore();
  assert.equal(await run(logs, join(dir, "none")), ""); // it cannot look
  assert.equal(await run(logs), "bc");
  assert.equal(await run(logs), "");
  await says("c");
  assert.equal(await run(logs), "c");
  const cited = (await usage.events()).events.filter(({ kind }) => kind === "cited");
  assert.equal(cited.length, 3);

  // One last written before any answer can have none.
  await utimes(join(logs, "b.jsonl"), new Date(), new Date("2020-01-01"));
  const served = (await usage.events()).events.filter((event) => event.kind === "served");
  opened.length = 0;
  await citedIn([logs], served, []);
  assert.deepEqual(opened, ["c"]);
});

test("what the hook gave counts as used when the session names it afterwards", async (t) => {
  const logs = await folder(t);
  const row = (text: string, n: number) =>
    `${JSON.stringify({ type: "assistant", sessionId: "b", timestamp: day(n), message: { content: [{ type: "text", text }] } })}\n`;
  const message = "claude-0a1b2c3d-0000-4000-8000-000000000001";
  const rows = [
    row("By green.", 1), // before it was given that
    row("By green, and [claude-0a1b2c3d..2].", 3),
    row("Not by claude-0a1b2c3d or blue.", 4),
  ];
  await writeFile(join(logs, "b.jsonl"), rows.join(""));
  await utimes(join(logs, "b.jsonl"), new Date(), new Date(day(6)));
  const told = Event.parse({
    ...{ at: day(2), kind: "told", source: "hook", v: 1, session: "b", on: "SessionStart" },
    ...{ messages: [`${message}-2`], decisions: ["green"], characters: 1, left: 0 },
  });
  assert.ok(told.kind === "told");
  const cited = await citedIn([logs], [told], said("green", 1));
  // The record had not received the decision by then, so its id was given whole.
  assert.deepEqual(cited, [
    { at: day(3), kind: "cited", session: "b", decision: "green" },
    { at: day(3), kind: "cited", session: "b", message: `${message}-2` },
  ]);
  const summary = summarizer(
    {
      events: [told, ...cited.map((one) => Event.parse({ ...one, source: "feeder", v: 1 }))],
      damaged: [],
    },
    said("green", 1),
    "UTC",
  );
  assert.deepEqual(
    [summary(day(3).slice(0, 10)).used.count, summary(day(2).slice(0, 10)).used.of],
    [2, 2],
  );
});

test("a failure is recorded when the usage file for a hook charge cannot be written", async (t) => {
  const root = await folder(t);
  const usage = new Usage(new LocalFolder(root), "hook");
  const blocked = join(root, "events", "2031-04-01", "hook.ndjson");
  await mkdir(blocked, { recursive: true });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(2)) });
  t.mock.method(console, "error", () => {});
  await usage.add({
    kind: "hook_charge",
    at: day(1),
    call: "call-1",
    model: "maker/one",
    usd: 0.5,
  });
  const { events } = await usage.events();
  assert.deepEqual(events, [
    {
      kind: "failure",
      tracked: true,
      at: day(2),
      source: "hook",
      v: 1,
      where: "hook_spending",
      why: "Error",
    },
  ]);
});

test("skipped ids reach daily health with advice for a newer item", () => {
  const { health } = summed([], 1, {
    kind: "health",
    source: "feeder",
    skipped: { id: "m-fern", why: "newer" },
  });
  assert.deepEqual(health.failures, [
    { where: "item m-fern", why: "newer", count: 1, untracked: 1 },
  ]);
  assert.deepEqual(explain("item m-fern", "newer"), {
    sentence: "A newer program wrote item m-fern.",
    advice: "Restart or update the feeder.",
  });
});

test("health reports the last stray file count without names", () => {
  const { health } = summed(
    [],
    1,
    { kind: "health", source: "feeder", strays: 2 },
    { kind: "health", source: "feeder", strays: 3 },
  );
  assert.deepEqual(health.failures, [
    { where: "record", why: "stray file", count: 3, untracked: 3 },
  ]);
});

test("acted persists the program, question and both readers without answers", async (t) => {
  const usage = new Usage(new LocalFolder(await folder(t)), "feeder", () => "1.2.3");
  await usage.add({
    kind: "acted",
    session: "b",
    item: "d1",
    given: day(1),
    at: day(2),
    models: ["maker/one", "other/two"],
  });
  const { events, damaged } = await usage.events();
  assert.deepEqual(damaged, []);
  assert.deepEqual(events, [
    {
      kind: "acted",
      session: "b",
      item: "d1",
      given: day(1),
      at: day(2),
      source: "feeder",
      v: 1,
      program: "1.2.3",
      wording: "s2",
      models: ["maker/one", "other/two"],
    },
  ]);
});

test("comparison versions follow the question and models actually used", async (t) => {
  const usage = new Usage(new LocalFolder(await folder(t)), "feeder");
  const check = does("replaces", "green", "yes");
  for (const link of check.does)
    for (const { judge } of link.checked) judge.version = "family0/judge0 d8";
  const judged = eventsOf([...said("green", 1), ...said("blue", 2, check)]).filter(
    (e) => e.kind === "judged",
  );
  await usage.addNew(judged);
  await usage.add(
    { kind: "ignored", session: "b", message: "m1", answers, result: "yes" },
    { kind: "crossed", session: "b", message: "m1", answers, result: "yes" },
    { kind: "against", session: "b", message: "m1", answers, result: "yes" },
    { kind: "served", tool: "what_holds", decisions: [], others: [], ms: 1, characters: 1 },
    { kind: "searched", hits: [], characters: 1 },
    { kind: "told", session: "b", on: "SessionStart", messages: ["m1"], characters: 1, left: 0 },
  );
  const { events, damaged } = await usage.events();
  assert.deepEqual(damaged, []);
  assert.equal(events.length, 7);
  for (const event of events) {
    assert.partialDeepStrictEqual(event, { program: pkg.version });
    if ("answers" in event) {
      assert.equal(
        event.wording,
        event.kind === "judged" ? "d8" : event.kind === "against" ? "s1" : "s2",
      );
      assert.deepEqual(
        event.answers,
        event.kind === "judged" ? [{ model: "family0/judge0", answer: "yes" }] : answers,
      );
    }
  }
});

test("legacy comparison events still give the same daily inputs to page and digest", async (t) => {
  const usage = new Usage(new LocalFolder(await folder(t)), "feeder");
  const legacy = [
    told("b", 1, "m1"),
    served("b", 1, "green"),
    {
      kind: "judged",
      question: "ends",
      decision: "green",
      answers,
      result: "yes",
      source: "feeder",
      at: day(1),
    },
  ].map((e) => Event.parse({ ...e, v: 1 }));
  await usage.storage.append(
    "events/2031-04-01/feeder.ndjson",
    legacy.map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  const read = await usage.events();
  assert.deepEqual(read, { events: legacy, damaged: [] });
  const summary = summarizer(read, [], "UTC")("2031-04-01");
  const record = new MemoryRecord(new LocalFolder(await folder(t)), testRedactor());
  const show = async (daily: Daily) => {
    const store = {
      record,
      now: () => new Date(day(1)),
      days: async (from: string, to: string) =>
        from <= daily.day && to >= daily.day ? [daily] : [],
      isOn: async () => true,
      heard: async () => day(1),
      turn: async () => {},
    };
    return [
      await createPageData(store).activity({ range: "2d", show: "all" }),
      await digestOf(store, "https://memory.example/", daily.day),
    ];
  };
  const enriched = read.events.map((e): Event => {
    if (e.kind === "told")
      return {
        ...e,
        program: pkg.version,
        omitted: [{ kind: "decision", id: "blue", reason: "space" }],
        draws: [],
      };
    if (e.kind === "judged") return { ...e, program: pkg.version, wording: "d8" };
    if (e.kind === "served") return { ...e, program: pkg.version };
    return e;
  });
  const current = summarizer({ events: enriched, damaged: [] }, [], "UTC")("2031-04-01");
  assert.deepEqual(await show({ ...current, madeAt: summary.madeAt }), await show(summary));
  await usage.addNew([
    { kind: "judged", question: "ends", decision: "green", answers, result: "yes", at: day(1) },
  ]);
  assert.equal((await usage.events()).events.length, 3);
  assert.deepEqual(
    { ...summarizer(await usage.events(), [], "UTC")("2031-04-01"), madeAt: summary.madeAt },
    summary,
  );
});

test("comparison versions identify the local source across writers", async (t) => {
  const env = { GROVEMEMORY_USAGE_DIR: await folder(t) };
  const hook = openUsage("hook", env);
  const feeder = openUsage("feeder", env);
  assert.ok(hook && feeder);
  await hook.add({
    kind: "told",
    session: "b",
    on: "SessionStart",
    messages: ["m1"],
    characters: 1,
    left: 0,
  });
  await feeder.add({ kind: "ignored", session: "b", message: "m1", answers, result: "yes" });
  const { events } = await hook.events();
  assert.equal(events.length, 2);
  const versions = events.map((event) => ("program" in event ? event.program : undefined));
  assert.match(versions[0] ?? "", /^[a-f0-9]{64}$/);
  assert.equal(versions[0], versions[1]);
});

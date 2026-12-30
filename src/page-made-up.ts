/**
 * Invented data for the owner's page, for whoever works on it and for its tests. Nothing here is a
 * real message, name or project, and no model is asked. It lives in memory and is gone with the
 * process.
 */
import type { Daily } from "./daily.ts";
import { dayIn, daysBefore, endOf, timeZoneOf } from "./days.ts";
import type { Decision, Message } from "./items.ts";
import type { PageStore } from "./page-data.ts";
import { MemoryRecord, type NewItem } from "./record.ts";
import { Redactor } from "./redact.ts";
import { FORMULA, type Point, score, weekOf } from "./score.ts";
import type { Event } from "./usage.ts";
import type { Storage } from "./storage.ts";

/**
 * - `some`: an ordinary week.
 * - `much`: a long history, long texts, and text that would do harm as markup.
 * - `none`: nothing yet.
 * - `stale`: nothing has come in since yesterday, and much waits.
 */
export const KINDS = ["some", "much", "none", "stale", "score", "first", "broken"] as const;
export type MadeUp = (typeof KINDS)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** One whose event has happened, as GitHub shows. Its id is one that is drawn for review. */
const DUE = "prices-1";

/** One invented decision: how many hours ago, where, the sentence, the words, and what else it has. */
type Line = [number, string, string, string, Partial<Decision & Pick<Message, "answering">>?];
const LINES: Line[] = [
  [170, "harbor", "The harbor site supports Node 24 and later.", "drop node 22 there"],
  [150, "quay", "Release notes are one paragraph.", "one paragraph max for release notes"],
  [122, "lantern", "The lantern API returns prices as text.", "just send the prices as strings"],
  [
    98,
    "lantern",
    "The lantern API returns prices in cents.",
    "yes, cents",
    {
      accepted: "Shall I return prices as whole cents?",
      does: does("replaces", 2),
    },
  ],
  [
    92,
    "harbor",
    "Harbor is not published until its prices are checked.",
    "hold off publishing till I've looked at the prices",
    {
      lasts: "until",
      until: "the prices are checked",
      answering: "Should I **publish** the harbor site?\n\nThe *price list* is ready.",
      holdsBack: true,
    },
  ],
  [75, "quay", "Send the boat list today.", "send the boat list today", { lasts: "once" }],
  [
    52,
    "quay",
    "A pull request is merged once its checks pass.",
    "you can merge when green",
    {
      applies: "everywhere",
    },
  ],
  [
    31,
    "lantern",
    "The lantern logo may become round.",
    "maybe a round logo?",
    { lasts: "leaning" },
  ],
  [
    27,
    "harbor",
    "Every hosted project uses PostgreSQL.",
    "postgres everywhere, no more sqlite",
    {
      applies: "everywhere",
    },
  ],
  [
    5,
    "harbor",
    "The **harbor map** opens on the pier.",
    `# First view

Open on the **pier**, even at *low tide*. Use \`pier-east\` as the starting point.

- Show the ferry stop.
- Keep the [tide chart](https://harbor.example/tides) nearby.

\`\`\`js
map.open({ center: "pier-east", show: ["ferry", "depth", "tides"] })
\`\`\`

| Landing | Nearest stop | Accessible route |
| --- | --- | --- |
| East pier | Ferry terminal | North promenade |

Test with https://harbor.example/landings/east-pier/accessible-routes/north-promenade`,
    { answering: "Where should the **map** open?\n\nCan we use the *pier*?" },
  ],
  [3, "quay", "The quay form asks for a boat's length first.", "length first, then the name"],
  [
    2,
    "quay",
    "Every hosted project uses PostgreSQL.",
    "I said postgres!",
    {
      applies: "everywhere",
      does: does("again", 8),
    },
  ],
  [
    20,
    "harbor",
    "The harbor site shows the new prices once their pull request is merged.",
    "put the new prices up when that PR is in",
    {
      id: DUE,
      lasts: "until",
      until: "the pull request with the new prices is merged",
    },
  ],
];
const HARMFUL = `<img src=x onerror="document.title='broken'"><script>document.title='broken'</script>`;

function does(
  how: Decision["does"][number]["how"],
  line: number,
  answer: "yes" | "unclear" = "yes",
): Decision["does"] {
  const judge = { name: "made-up", family: "made-up", version: "1" };
  return [{ to: `d${line}`, how, checked: [{ judge, answer }] }];
}

function linesOf(kind: MadeUp): Line[] {
  if (kind === "none") return [];
  if (kind !== "much")
    return [
      ...LINES,
      [
        48,
        "quay",
        "Release notes may include a list of changes.",
        "a list of changes would work",
        { id: "release-notes", does: does("replaces", 1, "unclear") },
      ],
    ];
  const parts = ["map", "price list", "boat form", "tide table", "mooring page", "crew list"];
  const rules = ["loads before the page does", "keeps its old address", "is read aloud in full"];
  const more = Array.from({ length: 200 }, (_, n): Line => {
    const [part, rule] = [parts[n % parts.length], rules[n % rules.length]];
    const project = ["harbor", "quay", "lantern", "breakwater-visitor-centre"][n % 4] ?? "";
    const hold = n % 40 === 0 && { lasts: "until" as const, until: "its test", holdsBack: true };
    const [sentence, words] = [`Number ${n}: the ${part} ${rule}.`, `the ${part} ${rule}, ok?`];
    if (n === 0)
      return [
        100,
        project,
        "The harbor map opens at the nearest public pier and shows the next two departures for each ferry. When a crossing is cancelled keep its time on the map and give the reason beside the name of the boat.",
        "Start at the closest pier. Keep cancelled ferries on the map so people can see why they aren't running.",
        hold || {},
      ];
    if (n === 40)
      return [
        160,
        project,
        sentence,
        "Keep the old address for the mooring page. People have it saved on their phones and the signs at every pier still point there. We can change the layout when the new season starts, but the links need to work all year.",
        {
          ...(hold || {}),
          answering: "Should we change the address when we update the mooring page?",
        },
      ];
    return [100 + n * 1.5, project, sentence, words, hold || {}];
  });
  const long = `The tide table ${"shows each harbor's high water, and ".repeat(12)}nothing else.`;
  return [
    ...LINES,
    [
      1,
      "harbor",
      `The sign says ${HARMFUL}`,
      HARMFUL,
      {
        holdsBack: true,
        answering:
          "![sign](/page/sign.png) [run](javascript:alert(1)) [guide](http://harbor.example/guide)",
      },
    ],
    [
      80,
      "quay",
      long,
      "x".repeat(300),
      {
        lasts: "until",
        until: long,
        holdsBack: true,
        answering: "Is this the whole entry?\n\n" + long,
      },
    ],
    ...more,
  ];
}

/** The merge that the decision `DUE` waited for, in a repository that is not there. */
function mergeOf(now: Date): NewItem[] {
  const at = new Date(now.getTime() - 9 * HOUR).toISOString();
  const day = `github-1-${at.slice(0, 10)}`;
  const judge = { name: "made-up", family: "made-up", version: "1" };
  const title = "Show the new prices";
  return [
    {
      ...{ id: day, kind: "events", saidAt: at, project: "harbor", address: "example/harbor" },
      ...{
        text: "",
        events: [{ what: "pull request", which: "#12", title, became: "merged", at }],
      },
    },
    {
      ...{ id: "merge-shown", kind: "evidence", saidAt: at, until: day, days: [day], text: "" },
      by: "made-up",
      shows: [
        {
          ...{ decision: DUE, became: "happened", event: { of: day, n: 0 } },
          checked: [{ judge, answer: "due" }],
        },
      ],
    },
  ];
}

function itemsOf(kind: MadeUp, now: Date): NewItem[] {
  const said = linesOf(kind).flatMap(([hours, project, text, words, more = {}], n): NewItem[] => {
    const saidAt = new Date(now.getTime() - hours * HOUR).toISOString();
    const { answering = more.accepted, ...decision } = more;
    const message = { id: `m${n}`, saidAt, session: `${project}-session`, project, text: words };
    return [
      { ...message, kind: "message", title: `Work on ${project}`, ...(answering && { answering }) },
      {
        ...{ id: `d${n}`, kind: "decision", saidAt, message: `m${n}`, text, words },
        ...{ lasts: "standing", holdsBack: false, applies: [project], does: [], ...decision },
      },
    ];
  });
  return kind === "none" ? [] : [...said, ...mergeOf(now)];
}

const searchId = (back: number) => "12345678-1234-4000-8000-" + String(back + 123456789012);

/** The summary of the day that is `back` days before today. */
function dayOf(kind: MadeUp, now: Date, timeZone: string, back: number): Daily {
  const day = daysBefore(dayIn(timeZone, now.toISOString()), back);
  const start = Date.parse(endOf(daysBefore(day, 1), timeZone)) + 1;
  const end = Math.min(now.getTime(), Date.parse(endOf(day, timeZone)));
  const time = (part: number) => new Date(start + (end - start) * part).toISOString();
  const session = (n: number) => `${["harbor", "quay", "lantern"][n % 3]}-session`;
  const times = kind === "much" ? 60 : 4;
  const told = Array.from({ length: times }, (_, n) => ({
    ...{ at: time((n + 1) / (times + 1)), session: session(n) },
    ...{ by: n % 4 === 1 ? "hook" : "what_holds", messages: n % 4 === 1 ? ["m8"] : [] },
    decisions: n % 4 === 0 ? ["d0", "d1", "d3", "d6", "d8"] : n % 4 === 1 ? [] : [`d${n % 12}`],
    characters: 400,
  }));
  const given = told.reduce((sum, { decisions }) => sum + decisions.length, 0);
  const typed = 40 + ((back * 17) % 60);
  const repeats = Math.round((typed * (1 + (back % 7) * 0.4)) / 100);
  const had = ["given", "no", "said there"] as const;
  const repeated = Array.from({ length: repeats }, (_, n) => ({
    ...{ at: time((n + 1.5) / (repeats + 2)), session: session(n + 1), message: "m11" },
    ...{ decision: "d8", had: had[(n + back) % 3] ?? "no" },
  }));
  const over =
    back % 2 ? [{ at: time(0.3), session: session(2), decision: "d2", by: "what_holds" }] : [];
  const others = back % 3 === 0 ? [{ at: time(0.6), session: session(1), message: "m9" }] : [];
  const ignored =
    back % 4 === 1 ? [{ at: time(0.7), session: session(2), message: "m11", decision: "d8" }] : [];
  const open = back % 5 === 2 ? [{ at: time(0.8), session: session(0), message: "m9" }] : [];
  const used = told.flatMap(({ at, session, decisions: [decision] }, n) =>
    decision && n % 3 === 0 ? [{ at, session, decision }] : [],
  );
  const quiet = kind === "broken" ? 2 * DAY : kind === "stale" ? 26 * HOUR : 40_000;
  const last = new Date(Math.min(now.getTime() - quiet, end)).toISOString();
  const cost = 0.6 + (back % 5) * 0.2;
  return {
    ...{ v: 2, day, timeZone, madeAt: new Date(end).toISOString() },
    repeated: { count: repeated.length, of: typed, cases: repeated },
    toldAfterOver: {
      ...{ count: over.length, of: given },
      cases: over.map((one) => ({ ...one, endedAt: time(0.1) })),
    },
    ignored: {
      ...{ count: ignored.length, of: Math.round(typed / 3), cases: ignored },
      ...{ unsure: [], differed: ignored.length },
    },
    othersWork: {
      ...{ count: others.length, of: times, cases: others },
      ...{ unsure: open, differed: open.length + others.length },
    },
    used: { count: used.length, of: given, cases: used },
    told,
    feed: [
      ...told.map(({ at, session, decisions, messages }, n) => ({
        at,
        session,
        on: n % 2 ? "PostToolBatch" : "SessionStart",
        ids: [...decisions, ...messages],
        named: n % 3 === 0 ? decisions.slice(0, 1) : [],
      })),
      {
        at: time(0.91),
        session: session(1),
        on: "UserPromptSubmit",
        ids: [],
        named: [],
        omitted: [{ kind: "decision", id: "d3", reason: "space" }],
      },
      {
        at: time(0.94),
        session: session(0),
        on: "search_memory",
        search: searchId(back),
        ids: ["d1", "d8", "m3"],
        named: ["d8"],
        ...(!back && { scores: [4.5, 0.94, 0.22], keywordOnly: [0] }),
        ms: 1300,
      },
      {
        at: time(0.96),
        session: session(2),
        on: "UserPromptSubmit",
        ids: ["m6", "d1", "d8"],
        named: ["d8"],
        omitted: [{ kind: "decision", id: "d0", reason: "relevance" }],
      },
    ],
    health: {
      ...(back === 0 && {
        outages: [
          {
            source: "feeder" as const,
            where: "server",
            why: "NoAnswer",
            count: 1,
            start: time(0.2),
            end: time(0.3),
          },
          {
            source: "feeder" as const,
            where: "decisions",
            why: "TimeoutError",
            count: 2,
            start: time(0.8),
          },
        ],
      }),
      running: [
        { source: "feeder", last },
        { source: "hook", last: kind === "broken" ? last : time(0.9) },
      ],
      sessions: [0, 1, 2].map((n) => ({ session: session(n), last: time(0.9 - n / 10) })),
      behind: {
        at: last,
        steps: [
          kind === "stale"
            ? { step: "messages", waiting: 37, oldest: new Date(now.getTime() - DAY).toISOString() }
            : { step: "messages", waiting: 0 },
          { step: "decisions", waiting: 2, oldest: last },
          { step: "evidence", waiting: null },
        ],
      },
      cost: {
        usd: cost,
        models: { "made-up/writer": cost * 0.7, "made-up/checker": cost * 0.3 },
        steps: { decisions: cost * 0.6, evidence: cost * 0.2, sessions: cost * 0.2 },
      },
      failures: back % 2 ? [] : [{ where: "decisions", why: "TimeoutError", count: 2 }],
      refused: back % 5 === 4 ? ["m-refused"] : [],
    },
  };
}

/** A record in memory that asks no model. */
export function emptyRecord(now?: () => Date): MemoryRecord {
  const files = new Map<string, string>();
  const storage: Storage = {
    create: async (path, text) => !files.has(path) && Boolean(files.set(path, text)),
    replace: async (path, text) => void files.set(path, text),
    append: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
    remove: async (path) => void files.delete(path),
    read: async (path) => files.get(path),
    list: async (folder) => [...files.keys()].filter((path) => path.startsWith(folder)).sort(),
  };
  const names = { find: async () => [], filter: async () => [] };
  const settings = { key: Buffer.alloc(32, 1), keep: [], remove: [], names };
  return new MemoryRecord(storage, new Redactor(async () => settings), now);
}

/** Invent observations, then let the usual scorer decide what to display. */
async function sampleScore(record: MemoryRecord, kind: MadeUp, now: Date, zone: string) {
  const at = now.toISOString();
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  const events: Event[] = [];
  const cases = [];
  for (let i = 0; i < 20; i++) {
    const id = "pier-" + i,
      message = "note-" + i;
    const text = `Use <b>blue</b> flags at pier ${i}.`;
    const saidAt = ago(24);
    await record.add({
      kind: "message",
      id: message,
      saidAt,
      session: "dock",
      project: "harbor",
      text,
    });
    await record.add({
      kind: "decision",
      id,
      message,
      saidAt,
      text,
      words: text,
      lasts: "standing",
      holdsBack: false,
      applies: ["harbor"],
      does: [],
    });
    const correction = { kind: "correction", of: id, from: "page", text: "" } as const;
    if (i < 16)
      await record.add({
        ...correction,
        id: "yes-" + i,
        saidAt: ago(21),
        sampled: true,
        says: "still true",
      });
    await record.add({
      ...correction,
      id: "end-" + i,
      saidAt: ago(4),
      sampled: i >= 16,
      says: "outdated",
    });
    const given = ago(i < 17 ? 6 : 2);
    const event = { source: "feeder", v: 1, session: "dock" } as const;
    events.push({ ...event, kind: "acted", item: id, at: given, given });
    if (i >= 16)
      events.push({
        ...event,
        kind: "told",
        at: ago(1),
        messages: [],
        decisions: [id],
        on: "start",
        characters: 20,
        left: 0,
      });
    cases.push({ id, day: dayIn(zone, ago(i + 1)), good: i < 14 });
  }
  const week = weekOf(dayIn(zone, at));
  const first = kind === "first";
  const history: Point[] = first
    ? []
    : [52, 55, 54, 57, 59, 59, 59, 61, 66, 71, 74].map((value, i) => ({
        value,
        version: FORMULA,
        week: daysBefore(week, 7 * (11 - i)),
        outOf: 100,
        range: { low: value - 9, high: value + 8 },
      }));
  const result = score(
    events.sort((a, b) => a.at.localeCompare(b.at)),
    await record.items(),
    {
      at,
      zone,
      history,
      heard: kind === "broken" ? ago(2) : at,
      helps: first
        ? { cases: cases.slice(0, 11), benefit: "unknown" }
        : { cases, benefit: "shown", shownOn: daysBefore(week, 26) },
    },
  );
  const { value, outOf, version, range } = result;
  if (value !== null && outOf) history.push({ week, value, outOf, version, range });
  return { ...result, lines: [history] };
}

/** All that the page needs, invented as of `now`, with the days of a zone. */
export async function madeUp(
  kind: MadeUp,
  now = new Date(),
  timeZone = timeZoneOf(),
): Promise<PageStore> {
  const record = emptyRecord();
  const scoring = kind === "score" || kind === "first" || kind === "broken";
  if (!scoring) for (const item of itemsOf(kind, now)) await record.add(item);
  const first = kind === "stale" ? 1 : 0;
  const days = Array.from({ length: kind === "none" ? 0 : 30 - first }, (_, n) =>
    dayOf(kind, now, timeZone, 29 - n),
  );
  const latest = days.at(-1);
  if (latest && scoring) latest.score = await sampleScore(record, kind, now, timeZone);
  const sessions = (days.at(-1)?.health.sessions ?? []).map(({ session: id }) => ({
    id,
    on: true,
    pending: false,
    revision: "",
  }));
  let isOn = true;
  const start = Date.now();
  const isThere = kind !== "none" && kind !== "stale" && kind !== "broken";
  return {
    ...{ record, madeUp: true },
    searchWords: async (ids) =>
      Object.fromEntries(
        ids
          .filter((id) => id === searchId(0))
          .map((id) => [id, kind === "much" ? HARMFUL : "which pier for evening ferries"]),
      ),
    days: async (from, to) => days.filter(({ day }) => day >= from && day <= to),
    before: async () =>
      kind === "none"
        ? undefined
        : {
            ...{ v: 1, madeAt: now.toISOString(), timeZone, from: "2031-01-02", to: "2031-02-01" },
            ...{ sessions: 3, typed: 1240, repeated: { count: 51, saidThere: 20 } },
            against: { count: 33, saidThere: 12, unsure: 4, differed: 9 },
          },
    panel: async () => ({ sessions, limit: 5, judgingLimit: 0.5 }),
    switchSession: async (id, on) => {
      const one = sessions.find((one) => one.id === id);
      if (one) Object.assign(one, { on, pending: true });
      return one;
    },
    isOn: async () => isOn,
    heard: async () =>
      isThere ? new Date(now.getTime() + Date.now() - start).toISOString() : undefined,
    turn: async (on) => void (isOn = on),
    server: async () => [{ name: "Region", value: "This machine" }],
  };
}

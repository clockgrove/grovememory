/**
 * What the owner's page shows, worked out by code from the record and the days' summaries, and what
 * its taps do. `src/page.ts` serves it. Failure descriptions use fixed sentences, never text from an error.
 */
import { judgingCost } from "./judging-cost.ts";
import { feedPage, type Filter } from "./activity-feed.ts";
import { createHash } from "node:crypto";
import { historyEntries } from "./answers.ts";
import type { Before } from "./before.ts";
import { correct, undo } from "./corrections.ts";
import { judgeChecks, type Checks, type choices } from "./judge-checks.ts";
import type { Storage } from "./storage.ts";
import type { Daily } from "./daily.ts";
import { dayIn, daysBefore, endOf } from "./days.ts";
import { explain } from "./explain.ts";
import type { Correction, Decision, Item, Message } from "./items.ts";
import { SAYS } from "./items.ts";
import { readingsOf } from "./readings.ts";
import {
  type Add,
  type Audience,
  setAudience,
  permissionScope,
  canUndo,
  isDecision,
  type Reword,
  wordingFor,
  writeSentence,
} from "./owner.ts";
import { GONE } from "./listen.ts";
import type { MemoryRecord } from "./record.ts";
import { segmentsOf, silentScore, withoutHelps } from "./score-summary.ts";
import type { Panel, Switch } from "./session-switches.ts";
import { inOrder } from "./order.ts";
import { deadlineOf, isListed, type Standing, standings } from "./view.ts";

export { SAYS };
export type Says = Correction["says"];

/** Whole days of the zone that the summaries go by, today's among them. */
export const RANGES = ["2d", "7d", "30d"] as const;
export type Range = (typeof RANGES)[number];
const DAYS = { "2d": 2, "7d": 7, "30d": 30 } as const satisfies Record<Range, number>;

/** The numbers. Each is the length of a list, and `activity` gives that list. */
export const MEASURES = ["repeated", "expired", "ignored", "crossed", "used"] as const;
export type Measure = (typeof MEASURES)[number];
export const SHOWS = ["all", "highlights", "issues", "errors", ...MEASURES] as const;
export type Show = (typeof SHOWS)[number];

/** What the page is made from. */
export interface PageStore {
  searchWords?(ids: string[]): Promise<Record<string, string>>;
  checks?: Storage;
  panel?(): Promise<Panel>;
  switchSession?(id: string, on: boolean): Promise<Switch | undefined>;
  record: MemoryRecord;
  /** The summary of each of these days that has one, oldest first. */
  days(from: string, to: string): Promise<Daily[]>;
  /** What was counted in the time before the memory, when that was done. */
  before?(): Promise<Before | undefined>;
  isOn(): Promise<boolean>;
  /** When the feeder last gave a sign on its open connection. Undefined without one. */
  heard(): Promise<string | undefined>;
  /** Comes back once it is saved. */
  turn(on: boolean): Promise<void>;
  /** More to show of the server, such as its region. */
  server?(): Promise<{ name: string; value: string }[]>;
  /** The page says so at its foot. */
  madeUp?: boolean;
  now?(): Date;
}

/** What shows how a decision stands. */
export interface Seen {
  at: string;
  /** Absent when what shows it is no longer in the record. */
  words?: string;
  whose?: "person" | "session" | "github";
  /** Only to github.com. */
  link?: string;
}

/** A decision in short. */
export interface Row {
  id: string;
  sentence: string;
  wording?: string;
  permission?: { all: boolean; session: string; sensitive: boolean };
  /** The owner's own words. */
  words: string;
  about: Decision["applies"];
  saidAt: string;
  untilAt?: string;
  state: Standing["state"] | "withdrawn";
  /** It is on the list of what holds. */
  listed: boolean;
  /** Listed, and sessions are told to ask first. */
  askFirst: boolean;
  /** What shows that its event has happened, while what it says to do then is still to be done. */
  due?: Seen;
  /** What the owner last said of it with a tap, as long as it stands so. */
  correction?: { id: string; says: Says; at: string };
}
/** One that waits for a tap. `sampled` when it was drawn, and not picked for a doubt about it. */
export type Waiting = Row & { sampled: boolean; answering?: string; doubt?: string };

export interface Happening {
  caseId?: string;
  id: string;
  kind: "told" | "failed" | "refused" | Measure;
  level: "ok" | "warn" | "bad";
  at: string;
  /** The judges could not tell, so it is in no number. */
  unsure?: boolean;
  never?: true;
  /** It is known of the day only, and `at` is that day's end, or when it was summed up. */
  wholeDay?: boolean;
  session?: string;
  /** For a repeated decision: how the session could have known it. */
  had?: Daily["repeated"]["cases"][number]["had"];
  /** Ids of `decisions` in the same answer. */
  decisions: string[];
  /** Messages it is about, in the owner's words. */
  messages: { session: string; words: string }[];
  /** For a failure: where, which kind and how often. */
  failure?: {
    where: string;
    why: string;
    count: number;
    end?: string;
    sentence: string;
    advice: string;
  };
}
export interface Activity {
  rows: Happening[];
  decisions: Record<string, Row>;
  /** Of repeated decisions alone: how many there are of each `had`. */
  split?: Record<NonNullable<Happening["had"]>, number>;
  /** Of what models judge alone: how many cases, how often the two differed, and what stayed open. */
  judges?: { of: number; differed: number; unsure: number };
  /** Give it as `before` for the next ones. */
  next?: string;
}

export interface Health {
  /** `silent`: the feeder is not connected. `behind`: something has waited for a while. */
  state: "running" | "behind" | "silent" | "empty";
  /** When the feeder last did something or gave a sign. */
  last?: string;
  /** How much waits, and since when the first of it. */
  waiting?: { count: number; oldest?: string };
}
interface Frame {
  at: string;
  /** The IANA zone that every day and time is shown in: that of the newest summary, or UTC. */
  timeZone: string;
  on: boolean;
  madeUp: boolean;
  health: Health;
}
export interface Overview extends Frame {
  checks?: Checks;
  score?: Daily["score"];
  segments: ReturnType<typeof segmentsOf>;
  scoreDecisions?: Record<string, Row>;
  today?: { messages: number; reminders: number };
  errors: number;
  ongoing: Happening[];
  /** With an `of` of 0, `count` says nothing. */
  measures: Record<Measure, { count: number; of: number }>;
  /** Repeated decisions before there was the memory, and of how many messages. */
  before?: { count: number; of: number };
  /** The owner's repeated decisions, for each day that has a summary. */
  trend: { day: string; count: number; of: number }[];
  review: Waiting[];
  activity: Activity;
}
export interface Decisions extends Frame {
  /** Newest first. */
  rows: Row[];
  review: Waiting[];
}
export interface DecisionDetail extends Row {
  ended?: { at: string; reason: string };
  lasts: Decision["lasts"];
  until?: string;
  /** What the session had proposed and the owner agreed to. */
  accepted?: string;
  confirmedAt?: string;
  source?: { session: string; title?: string; at: string; answering?: string };
  /** What else followed and shows how it stands. */
  shown?: Seen;
  /** The other decisions of its chain, oldest first. */
  history: (Row & { until?: string })[];
  previous?: string[];
}
// Allow 60 MB for retained items at 1.5 kB each. See docs/server.md.
const CAPACITY = 40_000;

export interface Settings extends Frame {
  capacity: { used: number; estimate: number; warning: boolean };
  sessions: (Switch & { name: string; last: string })[];
  limit?: number | undefined;
  today: number;
  judgingLimit?: number | undefined;
  judging: number;
  reading: number;
  steps: { step: string; waiting: number | null; oldest?: string }[];
  /** In dollars. */
  cost: { days: number; usd: number }[];
  /** Of the last 30 days, dearest first. */
  costOf: Record<"steps" | "models", { name: string; usd: number }[]>;
  listed: number;
  server: { name: string; value: string }[];
}

const HOUR = 60 * 60 * 1000;
/** Each part shows a sign of life more often than this, also when nobody types. */
const A_WHILE = HOUR;
/** One in so many of the decisions that hold is drawn by its id for the owner to look at. */
const ONE_IN = 8;
const DRAWN_FOR = 7 * 24 * HOUR;
const AT_ONCE = 50;

const isDrawn = (id: string) =>
  createHash("sha256").update(id).digest().readUInt32BE() % ONE_IN === 0;

/** A link of the record, when it leads to GitHub and nowhere else. */
export function linkToGitHub(link: string | undefined): string | undefined {
  const url = link === undefined ? null : URL.parse(link);
  return url?.origin === "https://github.com" && !url.username && !url.password
    ? url.href
    : undefined;
}
function seenIn({ entry }: Pick<NonNullable<Standing["shown"]>, "entry">): Seen | undefined {
  if (!entry) return undefined;
  const link = linkToGitHub(entry.link);
  return { at: entry.at, words: entry.words, whose: entry.whose, ...(link && { link }) };
}
type Placed = Pick<Happening, "at" | "id">;
const newestFirst = (a: Placed, b: Placed) => {
  const [one, other] = a.at === b.at ? [a.id, b.id] : [a.at, b.at];
  return one === other ? 0 : one < other ? 1 : -1;
};

function ending(standing: Standing | undefined): DecisionDetail["ended"] {
  if (!standing) return;
  const { state, by, shown, correction, decision } = standing;
  if (state === "happened" && shown) {
    if (!shown.entry && shown.at === decision.untilAt)
      return { at: shown.at, reason: "Time limit reached" };
    return {
      at: shown.entry?.at ?? shown.at,
      reason: shown.entry?.words ?? decision.until ?? "Event happened",
    };
  }
  if (state !== "ended" && state !== "replaced") return;
  if (by) return { at: by.saidAt, reason: by.text };
  if (correction) return { at: correction.saidAt, reason: "You marked it over" };
}

/** What the record says, looked up by id. */
function lookup(every: readonly Item[], now: Date) {
  const { items, nowOf } = readingsOf(every);
  const wordingOf = wordingFor(items);
  const scoped = permissionScope(items);
  const all = standings(items, { now: now.toISOString() });
  const byId = new Map(items.map((item) => [item.id, item]));
  const gone = new Set(items.flatMap((item) => (item.kind === "retraction" ? [item.item] : [])));
  const corrections = new Map<string, Correction>();
  for (const item of items.filter((item) => item.kind === "correction").sort(inOrder))
    if (!gone.has(item.id)) corrections.set(item.of, item);
  /**
   * Whether what the owner said of it with a tap is still how it stands. Words of theirs since, or
   * days without a sign, can have made it something to ask about again.
   */
  const stands = ({ says }: Correction, standing: Standing | undefined) => {
    if (says === "still true") return standing?.state !== "stale" && standing?.state !== "unsure";
    return standing === undefined || !isListed(standing);
  };
  const row = (decision: Decision): Row => {
    const { id, text: sentence, words, applies: about, saidAt } = decision;
    const standing = all.get(id);
    const untilAt = standing ? deadlineOf(standing) : decision.untilAt;
    const wording = wordingOf(decision);
    const { permission } = scoped(decision);
    const source = byId.get(decision.message);
    const due = standing?.due && (seenIn(standing.due) ?? { at: standing.due.at });
    const last = corrections.get(id);
    const correction = last && stands(last, standing) ? last : undefined;
    return {
      ...(permission &&
        source?.kind === "message" && { permission: { ...permission, session: source.session } }),
      ...(wording && { wording: wording.id }),
      ...{
        id,
        sentence: wording?.text ?? sentence,
        words,
        about,
        saidAt,
        state: standing?.state ?? "withdrawn",
      },
      listed: standing !== undefined && isListed(standing),
      askFirst: standing?.askFirst ?? false,
      ...(untilAt && { untilAt }),
      ...(due && { due }),
      ...(correction && {
        correction: { id: correction.id, says: correction.says, at: correction.saidAt },
      }),
    };
  };
  const decision = (id: string) => {
    const item = byId.get(nowOf(id) ?? "");
    return item?.kind === "decision" ? item : undefined;
  };
  const message = (id: string): Message | undefined => {
    const item = byId.get(id);
    return item?.kind === "message" ? item : undefined;
  };
  /** One taken back as a mistake is shown only when the owner did that. */
  const rows = () =>
    items
      .filter((item) => item.kind === "decision")
      .map(row)
      .filter(({ state, correction }) => state !== "withdrawn" || correction)
      .sort((a, b) => inOrder(b, a));
  return { items, all, row, rows, decision, message, wordingOf };
}
type Lookup = ReturnType<typeof lookup>;

/**
 * What to ask the owner about: what sessions have to ask about first, what readers could not tell,
 * and those drawn. Only the drawn ones say how right the list is, since nobody picked them.
 */
function reviewOf(rows: readonly Row[], now: Date, { all }: Lookup): Waiting[] {
  const recent = new Date(now.getTime() - DRAWN_FOR).toISOString();
  const waiting = rows
    .filter(({ correction }) => !correction)
    .map((row) => ({
      ...row,
      sampled:
        row.listed &&
        !row.askFirst &&
        row.state !== "unsure" &&
        row.saidAt >= recent &&
        isDrawn(row.id),
    }))
    .filter(({ sampled, askFirst, state }) => sampled || askFirst || state === "unsure");
  const rank = ({ askFirst, state }: Waiting) => (askFirst ? 0 : state === "unsure" ? 1 : 2);
  return waiting
    .sort((a, b) => rank(a) - rank(b))
    .map((row) => {
      const standing = all.get(row.id);
      const answering = standing?.decision.accepted ?? standing?.message.answering;
      const doubt =
        standing?.state !== "unsure"
          ? undefined
          : standing.how === "ends"
            ? "whether a later decision ended this one"
            : standing.how
              ? "whether a later decision replaced this one"
              : standing.decision.until
                ? `whether this has happened: ${standing.decision.until}`
                : "whether this is over";
      return { ...row, ...(answering && { answering }), ...(doubt && { doubt }) };
    });
}

function healthOf(days: readonly Daily[], now: Date, heard: string | undefined): Health {
  const did = days
    .flatMap(({ health }) => health.running)
    .flatMap(({ source, last }) => (source === "feeder" ? [last] : []));
  const last = [...did, ...(heard ? [heard] : [])].sort().at(-1);
  if (last === undefined) return { state: "empty" };
  const steps = days.findLast(({ health }) => health.behind)?.health.behind?.steps ?? [];
  const count = steps.reduce((sum, { waiting }) => sum + (waiting ?? 0), 0);
  const oldest = steps
    .flatMap((step) => (step.waiting && step.oldest ? [step.oldest] : []))
    .sort()[0];
  const isOld = (at: string) => now.getTime() - Date.parse(at) > A_WHILE;
  const isThere = heard !== undefined && now.getTime() - Date.parse(heard) <= GONE;
  return {
    state: !isThere ? "silent" : oldest && isOld(oldest) ? "behind" : "running",
    ...{ last, ...(count > 0 && { waiting: { count, ...(oldest && { oldest }) } }) },
  };
}

/**
 * The project each session works in, as it is what the owner calls it by. Two sessions of one project
 * get the beginning of their ids too.
 */
function namesOf(items: readonly Item[], days: readonly Daily[], connected: string[] = []) {
  const projects = new Map<string, string>();
  for (const item of items.filter((item) => item.kind === "message").sort(inOrder))
    if (item.project) projects.set(item.session, item.project);
  const active = new Set(
    days.flatMap(({ told, health }) =>
      [...told, ...health.sessions].flatMap(({ session }) => session ?? []),
    ),
  );
  for (const id of connected) active.add(id);
  const shared = Map.groupBy(active, (session) => projects.get(session));
  return (session: string) => {
    const project = projects.get(session);
    if (project === undefined) return session.slice(0, 8);
    const others = (shared.get(project) ?? []).filter((one) => one !== session);
    return others.length > 0 ? `${project} ${session.slice(0, 4)}` : project;
  };
}

function happeningsOf(
  days: readonly Daily[],
  recent: readonly Daily[],
  since: string,
  { message }: Lookup,
  nameOf: (session: string) => string,
  timeZone: string,
): Happening[] {
  const said = (id: string) => {
    const found = message(id);
    return found ? [{ session: nameOf(found.session), words: found.text }] : [];
  };
  const outages = new Map<string, Happening>();
  for (const { health } of recent)
    for (const failure of health.outages ?? []) {
      const { source, where, why, start: at, end } = failure;
      const id = `failed-${source}-${where}-${at}`;
      // A newer summary can close a row still open in an older copy.
      if (end && dayIn(timeZone, end) < since) {
        outages.delete(id);
        continue;
      }
      outages.set(id, {
        id,
        kind: "failed",
        level: end ? "ok" : "bad",
        at,
        decisions: [],
        messages: [],
        failure: { ...failure, ...explain(where, why) },
      });
    }
  const rows = days.flatMap((daily) => {
    const { day, madeAt, health } = daily;
    const end = endOf(day, timeZone);
    const wholeDay = { at: madeAt < end ? madeAt : end, wholeDay: true };
    type Case = Pick<Happening, "at" | "session" | "had" | "never"> & {
      decision?: string;
      message?: string;
      extract?: string;
    };
    const cases = (
      kind: Measure,
      level: Happening["level"],
      all: readonly Case[],
      unsure = false,
    ): Happening[] =>
      all.map(({ at, session, had, decision, message, never, extract }, n) => ({
        ...{ id: `${day}-${kind}-${unsure ? "unsure-" : ""}${n}`, kind, level, at },
        ...(kind === "ignored" && !unsure && message && { caseId: extract ?? message }),
        ...(unsure && { unsure }),
        ...(never && { never }),
        ...(session && { session: nameOf(session) }),
        ...(had && { had }),
        decisions: decision ? [decision] : [],
        messages: message ? said(message) : [],
      }));
    return [
      ...cases("repeated", "warn", daily.repeated.cases),
      ...cases("expired", "warn", daily.toldAfterOver.cases),
      ...cases("ignored", "warn", daily.ignored.cases),
      ...cases("ignored", "ok", daily.ignored.unsure, true),
      ...cases("crossed", "warn", daily.othersWork.cases),
      ...cases("crossed", "ok", daily.othersWork.unsure, true),
      ...cases("used", "ok", daily.used.cases),
      ...daily.told.map(
        ({ at, session, messages, decisions }, n): Happening => ({
          ...{ id: `${day}-told-${n}`, kind: "told", level: "ok", at, decisions },
          ...(session && { session: nameOf(session) }),
          messages: messages.flatMap(said),
        }),
      ),
      ...health.failures
        .filter((one) => !health.outages || one.untracked || one.why === "damaged line")
        .map(
          (failure, n): Happening => ({
            ...{ id: `${day}-failed-${n}`, kind: "failed", level: "bad", ...wholeDay },
            ...{
              decisions: [],
              messages: [],
              failure: {
                ...failure,
                count: failure.untracked ?? failure.count,
                ...explain(failure.where, failure.why),
              },
            },
          }),
        ),
      ...health.refused.map(
        (_, n): Happening => ({
          ...{ id: `${day}-refused-${n}`, kind: "refused", level: "bad", ...wholeDay },
          ...{ decisions: [], messages: [] },
        }),
      ),
    ];
  });
  return [...rows, ...outages.values()];
}

const isShown = (show: Show, { kind, level }: Happening) => {
  if (show === "highlights") return kind !== "told";
  if (show === "all" || (kind === "failed" && (show === "issues" || show === "errors")))
    return true;
  if (show === "issues") return level !== "ok";
  return show === "errors" ? level === "bad" : kind === show;
};

function activityOf(
  happenings: readonly Happening[],
  { decision, row }: Lookup,
  { show, before, most = AT_ONCE }: { show: Show; before?: string; most?: number },
): Activity {
  const [at = "", id = ""] = before?.split("~") ?? [];
  const wanted = happenings
    .filter((one) => isShown(show, one) && (!before || newestFirst({ at, id }, one) < 0))
    .sort(newestFirst);
  // Highlights include all concerns and trouble once. Only citations have a next page.
  const highlights = show === "highlights";
  const paged = highlights ? wanted.filter(({ kind }) => kind === "used") : wanted;
  const page = paged.slice(0, most);
  const last = page.at(-1);
  const rows =
    highlights && !before
      ? wanted.filter((one) => one.kind !== "used" || page.includes(one))
      : page;
  const ids = new Set(rows.flatMap(({ decisions }) => decisions));
  const found = [...ids].flatMap((id) => decision(id) ?? []);
  return {
    rows,
    decisions: Object.fromEntries(found.map((one) => [one.id, row(one)])),
    ...(last && paged.length > page.length && { next: `${last.at}~${last.id}` }),
  };
}

const sum = (days: readonly Daily[], of: (daily: Daily) => number) =>
  days.reduce((all, daily) => all + of(daily), 0);

export type PageData = ReturnType<typeof createPageData>;

/** What each route answers. Undefined when what it is asked about is not there. */
export function createPageData(store: PageStore) {
  const { record } = store;

  /** All that a route needs, read once for it. */
  async function snapshot() {
    const now = store.now?.() ?? new Date();
    // No zone is more than a day from UTC, and the summaries themselves say which one they go by.
    const utc = dayIn("UTC", now.toISOString());
    const [items, summaries, on, heard] = await Promise.all([
      record.items(),
      store.days(daysBefore(utc, 31), daysBefore(utc, -1)),
      store.isOn(),
      store.heard(),
    ]);
    const timeZone = summaries.at(-1)?.timeZone ?? "UTC";
    const today = dayIn(timeZone, now.toISOString());
    const back = (days: number) => daysBefore(today, days - 1);
    // One of another shape is replaced when the feeder next sums up the days.
    const month = summaries.filter(({ v, day }) => v === 2 && day >= back(30) && day <= today);
    const found = lookup(items, now);
    const frame: Frame = {
      ...{ at: now.toISOString(), on, madeUp: store.madeUp ?? false },
      timeZone,
      health: healthOf(month, now, heard),
    };
    const daysOf = (range: Range) => month.filter(({ day }) => day >= back(DAYS[range]));
    const happenings = (range: Range) =>
      happeningsOf(daysOf(range), month, back(DAYS[range]), found, namesOf(items, month), timeZone);
    const latest = month.findLast((one) => one.score);
    const sign = [heard, latest?.madeAt].sort().filter(Boolean).at(-1);
    const score =
      latest?.score && sign && now.getTime() - Date.parse(sign) >= 86_400_000
        ? silentScore(latest.score, today)
        : latest?.score;
    return { now, items, month, found, frame, daysOf, happenings, today, score };
  }

  const checksFor = ({ items, month, today, frame }: Awaited<ReturnType<typeof snapshot>>) =>
    store.checks && judgeChecks(store.checks, items, record, month, today, frame.at);
  return {
    async check({ id, choice }: { id: string; choice: (typeof choices)[number] }) {
      return (await checksFor(await snapshot()))?.answer(id, choice);
    },
    async uncheck({ id }: { id: string }) {
      return (await checksFor(await snapshot()))?.undo(id);
    },
    async overview({ range }: { range: Range }): Promise<Overview> {
      const [view, before] = await Promise.all([snapshot(), store.before?.()]);
      const { now, found, frame, daysOf, happenings, today } = view;
      const checks = (await checksFor(view))?.checks;
      const score =
        view.score && checks && checks.agreement === undefined
          ? withoutHelps(view.score)
          : view.score;
      const days = daysOf(range);
      const summary = days.find(({ day }) => day === today);
      const all = happenings(range);
      const ongoing = all
        .filter((one) => one.kind === "failed" && !one.wholeDay && !one.failure?.end)
        .sort(newestFirst);
      const latest = all.filter((one) => one.kind !== "failed");
      const count = (kind: Measure) => all.filter((one) => one.kind === kind && !one.unsure).length;
      return {
        ...frame,
        checks,
        segments: segmentsOf(score),
        ...(score && {
          score,
          scoreDecisions: Object.fromEntries(
            Object.values(score.examples ?? {})
              .flat()
              .flatMap(({ decision }) => {
                const one = decision && found.decision(decision);
                return one ? [[decision, found.row(one)]] : [];
              }),
          ),
        }),
        today: summary && { messages: summary.repeated.of, reminders: summary.toldAfterOver.of },
        ongoing,
        errors: ongoing.length + latest.filter(({ level }) => level === "bad").length,
        measures: {
          repeated: { count: count("repeated"), of: sum(days, ({ repeated }) => repeated.of) },
          expired: { count: count("expired"), of: sum(days, (one) => one.toldAfterOver.of) },
          ignored: { count: count("ignored"), of: sum(days, ({ ignored }) => ignored.of) },
          crossed: { count: count("crossed"), of: sum(days, ({ othersWork }) => othersWork.of) },
          used: { count: count("used"), of: sum(days, ({ used }) => used.of) },
        },
        ...(before && { before: { count: before.repeated.count, of: before.typed } }),
        trend: days.map(({ day, repeated: { count, of } }) => ({ day, count, of })),
        review: reviewOf(found.rows(), now, found),
        activity: activityOf(latest, found, { show: "all", most: 5 }),
      };
    },

    async decisions(_: object = {}): Promise<Decisions> {
      const { now, found, frame } = await snapshot();
      const rows = found.rows();
      return { ...frame, rows, review: reviewOf(rows, now, found) };
    },

    async decision(asked: { id: string }): Promise<DecisionDetail | undefined> {
      const { items, month, found } = await snapshot();
      const decision = found.decision(asked.id);
      if (!decision) return undefined;
      const { id } = decision;
      const standing = found.all.get(id);
      const message = found.message(decision.message);
      const { lasts, until, accepted } = standing?.decision ?? decision;
      const { due, shown } = standing ?? {};
      const ended = ending(standing);
      const seen = shown && shown.entry?.at !== due?.entry?.at ? seenIn(shown) : undefined;
      const wording = found.wordingOf(decision);
      const chain = standing ? historyEntries(items, id) : [];
      return {
        ...found.row(decision),
        ...(ended && { ended }),
        ...{ lasts, ...(until && { until }), ...(accepted && { accepted }) },
        ...(standing && { confirmedAt: standing.confirmedAt }),
        ...(message && {
          source: {
            ...{ session: namesOf(items, month)(message.session), at: message.saidAt },
            ...(message.title && { title: message.title }),
            ...(message.answering && { answering: message.answering }),
          },
        }),
        ...(seen && { shown: seen }),
        ...(wording && { previous: wording.previous }),
        history: chain.flatMap((one) => {
          if (one.type !== "decision" || one.id === id) return [];
          const other = found.decision(one.id);
          return other ? [{ ...found.row(other), ...(one.until && { until: one.until }) }] : [];
        }),
      };
    },

    async previews({ ids }: { ids: string[] }) {
      return (await store.searchWords?.(ids)) ?? {};
    },
    async feed({ only, before }: { only?: Filter | undefined; before?: string | undefined }) {
      const { found, month, today, frame, now, daysOf } = await snapshot();
      const { items } = found;
      const name = namesOf(items, month);
      const page = feedPage(month, today, items, name, found.decision, found.row, only, before);
      const failures = happeningsOf([], month, today, found, name, frame.timeZone);
      const current = failures.findLast((r) => !r.failure?.end);
      const refused = daysOf("7d").some((d) => d.health.refused.length);
      return {
        ...frame,
        ...page,
        review: reviewOf(found.rows(), now, found),
        alert: current?.failure?.sentence ?? (refused ? "An item could not be saved" : undefined),
      };
    },
    async activity({ range, show, before }: { range: Range; show: Show; before?: string }) {
      const { found, frame, daysOf, happenings, score, items, month } = await snapshot();
      const asked = { show, ...(before && { before }) };
      const all = happenings(range);
      // A hold can still limit the score long after its daily row has aged out.
      const visible = new Set(all.map((one) => one.caseId));
      const nameOf = namesOf(items, month);
      for (const caseId of score?.breaches ?? []) {
        if (visible.has(caseId)) continue;
        const holds = score?.holdCases?.filter((one) => one.extract === caseId);
        if (holds?.length) {
          const { at, session } = holds[0]!;
          all.push({
            id: `hold-${caseId}`,
            caseId,
            kind: "ignored",
            level: "warn",
            at,
            session: nameOf(session),
            decisions: holds.map(({ decision }) => decision),
            messages: [],
          });
          continue;
        }
        const message = found.message(caseId);
        if (!message) continue;
        const session = nameOf(message.session);
        all.push({
          id: `hold-${caseId}`,
          caseId,
          kind: "ignored",
          level: "warn",
          at: message.saidAt,
          session,
          decisions: [],
          messages: [{ session, words: message.text }],
        });
      }
      const days = daysOf(range);
      const times = (had: Happening["had"]) => all.filter((one) => one.had === had).length;
      const judged =
        show === "ignored"
          ? days.map(({ ignored }) => ignored)
          : show === "crossed"
            ? days.map(({ othersWork }) => othersWork)
            : [];
      const total = (of: (one: (typeof judged)[number]) => number) =>
        judged.reduce((sum, one) => sum + of(one), 0);
      return {
        ...frame,
        ...activityOf(all, found, asked),
        ...(show === "repeated" && {
          split: { given: times("given"), "said there": times("said there"), no: times("no") },
        }),
        ...(judged.length > 0 && {
          judges: {
            of: total((one) => one.of),
            differed: total(({ differed }) => differed),
            unsure: total(({ unsure }) => unsure.length),
          },
        }),
      };
    },

    async settings(_: object = {}): Promise<Settings> {
      const { items, month, found, frame, daysOf, today } = await snapshot();
      const panel: Panel = (await store.panel?.()) ?? { sessions: [] };
      const nameOf = namesOf(
        items,
        month,
        panel.sessions.map((one) => one.id),
      );
      const seen = new Map<string, string>();
      for (const { session, last } of month.flatMap(({ health }) => health.sessions))
        if (last > (seen.get(session) ?? "")) seen.set(session, last);
      const titles = new Map<string, string>();
      for (const item of items.filter((item) => item.kind === "message").sort(inOrder)) {
        if (item.title) titles.set(item.session, item.title);
        if (item.saidAt > (seen.get(item.session) ?? "")) seen.set(item.session, item.saidAt);
      }
      const costOf = (part: "steps" | "models") => {
        const spent = new Map<string, number>();
        for (const [name, usd] of month.flatMap(({ health }) => Object.entries(health.cost[part])))
          spent.set(name, (spent.get(name) ?? 0) + usd);
        return [...spent].map(([name, usd]) => ({ name, usd })).sort((a, b) => b.usd - a.usd);
      };
      const todayCost = month.find((day) => day.day === today)?.health.cost;
      const judging = todayCost?.judging ?? judgingCost(todayCost?.steps ?? {});
      return {
        ...frame,
        capacity: {
          used: items.length,
          estimate: CAPACITY,
          warning: items.length >= CAPACITY * 0.75,
        },
        limit: panel.limit,
        today: todayCost?.usd ?? 0,
        judgingLimit: panel.judgingLimit,
        judging,
        reading:
          todayCost?.reading ?? (todayCost?.usd ?? 0) - judging - (todayCost?.steps.relevance ?? 0),
        sessions: panel.sessions
          .map((one) => ({
            ...one,
            name: titles.get(one.id) ?? nameOf(one.id),
            last: seen.get(one.id) ?? "",
          }))
          .sort((a, b) => (a.last < b.last ? 1 : -1)),
        steps: month.findLast(({ health }) => health.behind)?.health.behind?.steps ?? [],
        cost: RANGES.map((range) => ({
          ...{ days: DAYS[range], usd: sum(daysOf(range), ({ health }) => health.cost.usd) },
        })),
        costOf: { steps: costOf("steps"), models: costOf("models") },
        listed: found.rows().filter(({ listed }) => listed).length,
        server: (await store.server?.()) ?? [],
      };
    },

    audience: (sent: Audience) => setAudience(record, sent),
    add: (sent: Add) => writeSentence(record, sent),
    reword: (sent: Reword) => writeSentence(record, sent),
    async tap(sent: { id: string; decision: string; says: Says; sampled: boolean }) {
      const { id, decision, says, sampled } = sent;
      if (!isDecision(await record.get(decision))) return undefined;
      const saved = await correct(record, { ...{ id, of: decision, says, sampled }, from: "page" });
      return { saved: saved.id };
    },

    async undo({ id }: { id: string }) {
      if (!canUndo(await record.get(id))) return undefined;
      await undo(record, id);
      return { undone: id };
    },

    async session({ id, on }: { id: string; on: boolean }) {
      return store.switchSession?.(id, on);
    },
    async off({ off }: { off: boolean }) {
      await store.turn(!off);
      return { on: await store.isOn() };
    },
  };
}

export type Feed = Awaited<ReturnType<PageData["feed"]>>;

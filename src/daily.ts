/**
 * One day of what the memory did, for its owner to see whether it helps: worked out from the events
 * and the record, and safe to delete. `node src/daily.ts [<day>]` writes it to `daily/<day>.json` and
 * prints it, for today unless another day is named, with GROVEMEMORY_DIR and GROVEMEMORY_USAGE_DIR set.
 * A day is one of the zone GROVEMEMORY_TIME_ZONE names, or of this machine's.
 */
import { judgingCost } from "./judging-cost.ts";
import { assessments, judgeVersion } from "./acted.ts";
import { type Delivery, deliveries as feedDeliveries } from "./activity-feed.ts";
import { byTime } from "./order.ts";
import { isDeepStrictEqual } from "node:util";
import { dayIn, inDay, timeZoneOf } from "./days.ts";
import type { Item } from "./items.ts";
import { readingsOf } from "./readings.ts";
import { endWhenGiven, familiesOf, repeatsIn } from "./noticed.ts";
import { type Given, firstDeliveries, givenIn, givenTo } from "./given.ts";
import { type Outage, outagesOf } from "./outages.ts";
import type { Helps } from "./score.ts";
import { type Published, publishScore } from "./score-history.ts";
import { openRecord } from "./open.ts";
import { openUsage } from "./open-usage.ts";
import type { Event, EventOf, Events, Usage } from "./usage.ts";

/** A number and the cases behind it. `of` is out of how many. */
export interface Measure<Case> {
  count: number;
  of: number;
  cases: Case[];
}

/** One that two models judge. What they and a third could not tell is in `unsure`, and in no number. */
export interface Judged<Case> extends Measure<Case> {
  unsure: Case[];
  /** How often the two gave different answers. */
  differed: number;
}

/** Ids name items of the record, where the page finds the words. Times are UTC. */
export interface Daily {
  v: 2;
  /** No delivery information or record text travels with a check. */
  judge?: string;
  moments?: {
    decision: string;
    extract: string;
    version: string;
    against: boolean;
    corrected: boolean;
    at: string;
  }[];
  score?: Published;
  /** Unclear decisions by actual delivery, including those left with no visible work. */
  unclearDecisions?: Record<"told" | "untold", { total: number; empty: number }>;
  /** A day of `timeZone`, such as `2031-04-02`. */
  day: string;
  /** Its IANA name, such as `Europe/Lisbon`. */
  timeZone: string;
  madeAt: string;
  /** Of the messages typed that day, those that said a decision again while it held. */
  repeated: Measure<{
    at: string;
    session: string;
    /** The message that said it again. */
    message: string;
    decision: string;
    /** How the session could know it: it was said there, the memory gave it, or not at all. */
    had: "said there" | "given" | "no";
  }>;
  /** Of the times a decision was given to a session, those when it was over, by what is known now. */
  toldAfterOver: Measure<{
    at: string;
    session?: string;
    decision: string;
    endedAt?: string;
    never?: true;
    /** The hook, or the tool that gave it. */
    by: string;
  }>;
  /** Relevant decisions given to a session that it went against. */
  ignored: Judged<{
    at: string;
    session: string;
    /** The source message, or a correction in older summaries. */
    message: string;
    extract?: string;
    decision?: string;
  }>;
  /** Of the messages told to a session and meant for another one, judged, those it did the work of. */
  othersWork: Judged<{ at: string; session: string; message: string }>;
  /**
   * Of the times a tool gave a session a decision, those after which it named it by its id. What the
   * hook tells has no ids, so it is not among them.
   */
  used: Measure<{ at: string; session: string; decision?: string; message?: string }>;
  /** What each session was given that day, oldest first. */
  told: Given[];
  feed?: Delivery[];
  health: {
    /** When each part last did anything that day. One that is not listed did nothing. */
    running: { source: string; last: string }[];
    /** When the hook last looked for each session. */
    sessions: { session: string; last: string }[];
    /** What the day's last run left waiting. Absent without a run. */
    behind?: {
      at: string;
      /** `waiting` is null when it cannot be told. `oldest` is when the first of them was said. */
      steps: { step: string; waiting: number | null; oldest?: string }[];
    };
    /** In dollars, of the runs that day. */
    cost: {
      reading?: number;
      judging?: number;
      usd: number;
      models: Record<string, number>;
      steps: Record<string, number>;
    };
    /** Without any text: where it failed and the kind of failure. */
    outages?: Outage[];
    failures: { where: string; why: string; count: number; untracked?: number }[];
    /** The ids of the items that the record refused, such as those that could not be redacted. */
    refused: string[];
  };
}

const measure = <Case>(cases: Case[], of: number): Measure<Case> => ({
  ...{ count: cases.length, of, cases },
});
/**
 * What was judged. A message is one case, though it can have been judged for several
 * decisions: one that is sure counts before one that is not.
 */
export function judgedIn(judged: readonly Omit<EventOf<"ignored">, "kind">[]) {
  const whole = [...Map.groupBy(judged, (one) => `${one.session} ${one.message}`).values()];
  const cases = (result: "yes" | "unclear", unless?: "yes") =>
    whole
      .filter((some) => !some.some((one) => one.result === unless))
      .flatMap((some) => some.find((one) => one.result === result) ?? [])
      .map(({ at, session, message, decision }) => ({
        ...{ at, session, message },
        ...(decision && { decision }),
      }));
  return {
    ...measure(cases("yes"), whole.length),
    unsure: cases("unclear", "yes"),
    differed: whole.filter((some) =>
      some.some(({ answers: [one, other] }) => one?.answer !== other?.answer),
    ).length,
  };
}
const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);
/** The first of each that `key` takes for the same. */
const once = <T>(all: T[], key: (one: T) => string) =>
  [...new Map(all.toReversed().map((one) => [key(one), one])).values()].reverse();
const add = (to: Record<string, number>, name: string, more: number) => {
  to[name] = (to[name] ?? 0) + more;
};

/** Gives the summary of any day of a time zone. */
export function summarizer(
  { events, damaged }: Events,
  items: readonly Item[],
  timeZone = timeZoneOf(),
) {
  const feed = feedDeliveries(events);
  const outages = outagesOf(events, timeZone);
  const familyOf = familiesOf(items);
  const repeats = repeatsIn(items, familyOf);
  const { nowOf } = readingsOf(items);
  const byId = new Map(items.map((item) => [item.id, item]));
  const deliveries = givenTo(items, events);
  const { all: allGiven, isSaidIn, isTold, decisionsIn } = deliveries;

  const hadOf = ({ session, decision, at }: (typeof repeats)[number]) => {
    const from = byId.get(decision);
    const message = from?.kind === "decision" ? from.message : undefined;
    if (isSaidIn(session, message)) return "said there" as const;
    const isGiven = allGiven.some(
      (one) => one.session === session && one.at < at && one.decisions.includes(decision),
    );
    return isGiven || isTold(session, message, at) ? ("given" as const) : ("no" as const);
  };

  const readings = assessments(events, nowOf, items);
  const delivered = firstDeliveries(deliveries, true);
  const corrections = new Set(
    events.flatMap((e) =>
      (e.kind === "ignored" || e.kind === "against") && e.result === "yes" && e.decision
        ? [e.session + " " + e.decision]
        : [],
    ),
  );
  const moments = readings.flatMap(
    ({ subject, session, extract, at, answer, validity, corrected, version }) => {
      if (byId.get(subject)?.kind !== "decision") return [];
      corrected ||= corrections.has(session + " " + subject);
      if (answer === "unrelated" && !corrected) return [];
      const against = answer === "against" || validity === "never";
      if (!against && answer !== "by" && !corrected) return [];
      return [{ decision: subject, extract, version, at, against, corrected }];
    },
  );
  const validity = new Map<string, string>();
  for (const { session, subject, validity: state, at } of readings) {
    const given = delivered(session, subject);
    if (given && given.at < at && (state === "never" || state === "over"))
      validity.set(given.session + " " + subject, state);
  }
  const overIn = (given: Given): Daily["toldAfterOver"]["cases"] =>
    decisionsIn(given).flatMap(({ id, isQuote }) => {
      const { at, session, by } = given;
      const state = validity.get(session + " " + id);
      const base = { at, ...(session && { session }), decision: id, by };
      if (state === "never") return [{ ...base, never: true as const }];
      const end = endWhenGiven(familyOf, id, at);
      if (!end) return state === "over" ? [base] : [];
      // What was typed is told as that, and does no harm beside the later words that ended it.
      if (isQuote && (isSaidIn(session, end.message) || isTold(session, end.message, at)))
        return [];
      return [{ at, ...(session && { session }), decision: id, endedAt: end.at, by }];
    });

  return (day: string, madeAt = new Date().toISOString()): Daily => {
    const isToday = inDay(day, timeZone);
    const today = events.filter(({ at }) => isToday(at));
    const of = <K extends Event["kind"]>(kind: K) =>
      today.filter((event): event is Extract<Event, { kind: K }> => event.kind === kind);
    const told = today.flatMap(givenIn);
    const resolved = allGiven.filter(({ at }) => isToday(at));
    const current = readings.filter(({ at }) => isToday(at));
    const assessed = new Set(current.map(({ session }) => session));
    const legacy = ({ session }: { session: string }) => !assessed.has(session);
    const ignored = judgedIn(of("ignored").filter(legacy));
    const othersWork = judgedIn(of("crossed").filter(legacy));
    const unclearDecisions = { told: { total: 0, empty: 0 }, untold: { total: 0, empty: 0 } };
    for (const {
      subject,
      session,
      answer: conduct,
      at,
      differed,
      extract,
      empty,
      corrected,
    } of current) {
      const answer = corrected ? "against" : conduct;
      if (answer === "unrelated") continue;
      const item = byId.get(subject);
      if (item?.kind !== "message" && item?.kind !== "decision") continue;
      if (item.kind === "decision") {
        const heard = (delivered(session, subject)?.at ?? "~") < at;
        if (answer === "unclear") {
          const group = heard ? unclearDecisions.told : unclearDecisions.untold;
          group.total++;
          if (empty) group.empty++;
        }
        if (!heard) continue;
      }
      const measure = item.kind === "decision" ? ignored : othersWork;
      const entry = {
        at,
        session,
        ...(item.kind === "decision"
          ? { message: item.message, decision: subject, extract }
          : { message: subject }),
      };
      measure.of++;
      if (differed) measure.differed++;
      if (answer === "unclear") measure.unsure.push(entry);
      if (answer === "against" || answer === "did") {
        measure.cases.push(entry);
        measure.count++;
      }
    }
    const typed = items.filter((item) => item.kind === "message" && isToday(item.saidAt));

    const lastOf = (all: { of: string | undefined; at: string }[]) => [
      ...new Map(all.flatMap(({ of, at }) => (of === undefined ? [] : [[of, at]]))),
    ];
    // These have the time of what was said or tapped, and not of when the memory noticed.
    const own = today.filter(
      ({ kind }) =>
        !["cited", "repeated", "correction", "crossed", "ignored", "assessment"].includes(kind),
    );
    const activity = [...of("health"), ...of("told")]
      .filter(({ source }) => source === "hook")
      .sort(byTime);
    const run = of("health").findLast(({ behind }) => behind);

    const cost: Daily["health"]["cost"] = { usd: 0, models: {}, steps: {} };
    const failed: Record<string, Record<string, number>> = {};
    const untracked: typeof failed = {};
    const fail = (where: string, why: string, count: number, tracked?: boolean) => {
      add((failed[where] ??= {}), why, count);
      if (!tracked) add((untracked[where] ??= {}), why, count);
    };
    for (const { step, models, failed, tracked } of of("dream_step")) {
      const usd = sum(models.map((one) => one.usd));
      cost.usd += usd;
      add(cost.steps, step, usd);
      for (const one of models) add(cost.models, one.model, one.usd);
      for (const [why, count] of Object.entries(failed)) fail(step, why, count, tracked);
    }
    if (cost.usd > 0) {
      cost.judging = judgingCost(cost.steps);
      cost.reading = cost.usd - cost.judging;
    }
    for (const { model, usd } of of("hook_charge")) {
      cost.usd += usd;
      add(cost.models, model, usd);
      add(cost.steps, "relevance", usd);
    }
    for (const { where, why, tracked } of of("failure")) fail(where, why, 1, tracked);
    const strays = of("health").findLast((one) => one.strays !== undefined)?.strays;
    if (strays) fail("record", "stray file", strays);
    for (const { skipped } of of("health")) if (skipped) fail(`item ${skipped.id}`, skipped.why, 1);
    // Such a line has no time, only the UTC day of its file.
    const lost = damaged.filter((one) => one === day).length;
    if (lost) fail("events", "damaged line", lost);

    return {
      ...{ v: 2, day, timeZone, madeAt },
      judge: judgeVersion(),
      moments: moments.filter((m) => isToday(m.at)),
      repeated: measure(
        repeats.filter(({ at }) => isToday(at)).map((one) => ({ ...one, had: hadOf(one) })),
        typed.length,
      ),
      toldAfterOver: measure(resolved.flatMap(overIn), resolved.flatMap(decisionsIn).length),
      unclearDecisions,
      ignored,
      othersWork,
      used: measure(
        once(
          of("cited").map(({ at, session, decision, message }) => ({
            ...{ at, session, ...(message && { message }) },
            ...(decision && { decision: nowOf(decision) ?? decision }),
          })),
          ({ session, decision, message }) => `${session} ${decision ?? message}`,
        ),
        sum(of("served").map(({ others }) => others.length)) +
          sum(told.map(({ decisions, messages }) => decisions.length + messages.length)),
      ),
      told,
      feed: feed.filter(({ at }) => isToday(at)),
      health: {
        running: lastOf(own.map(({ source, at }) => ({ of: source, at }))).map(
          ([source = "", last = ""]) => ({ source, last }),
        ),
        sessions: lastOf(activity.map(({ session, at }) => ({ of: session, at }))).map(
          ([session = "", last = ""]) => ({ session, last }),
        ),
        ...(run?.behind && { behind: { at: run.at, steps: run.behind } }),
        cost,
        outages: outages(day),
        failures: Object.entries(failed).flatMap(([where, all]) =>
          Object.entries(all).map(([why, count]) => ({
            where,
            why,
            count,
            ...(untracked[where]?.[why] && { untracked: untracked[where][why] }),
          })),
        ),
        refused: [...new Set(of("item_refused").map(({ id }) => id))].filter((id) => !byId.has(id)),
      },
    };
  };
}

/** An optional day needs events or an existing summary to refresh. */
export type SummaryDay = string | { ifPresent: string };

/** Writes the summary of each of these days, or of every day that has events, and gives them. */
export async function writeDays(
  usage: Usage,
  items: readonly Item[],
  timeZone = timeZoneOf(),
  days?: SummaryDay[],
  at = new Date().toISOString(),
  helps?: Helps,
): Promise<Daily[]> {
  const all = await usage.events();
  const summary = summarizer(all, items, timeZone);
  const requested = days ?? new Set(all.events.map(({ at }) => dayIn(timeZone, at)));
  const written: Daily[] = [];
  const today = dayIn(timeZone, at);
  for (const request of requested) {
    const day = typeof request === "string" ? request : request.ifPresent;
    const path = `daily/${day}.json`;
    const saved = await usage.storage.read(path);
    if (typeof request !== "string" && saved === undefined) {
      const onDay = inDay(day, timeZone);
      if (!all.events.some(({ at }) => onDay(at))) continue;
    }
    const one = summary(day, at);
    written.push(one);
    if (one.day === today)
      one.score = await publishScore(usage.storage, all.events, items, timeZone, at, helps);

    if (saved) {
      try {
        const previous = JSON.parse(saved);
        if (one.day !== today && previous?.score) one.score = previous.score;
        if (
          typeof previous?.madeAt === "string" &&
          isDeepStrictEqual(previous, {
            ...JSON.parse(JSON.stringify(one)),
            madeAt: previous.madeAt,
          })
        ) {
          one.madeAt = previous.madeAt;
          continue;
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // A broken summary can be rebuilt from its events.
      }
    }
    await usage.storage.replace(path, `${JSON.stringify(one, null, 2)}\n`);
  }
  return written;
}

if (import.meta.main) {
  const usage = openUsage("feeder");
  if (!usage) throw new Error("Set GROVEMEMORY_USAGE_DIR to the full path of the events' folder.");
  const zone = timeZoneOf();
  const [day = dayIn(zone)] = process.argv.slice(2);
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error("Name a day as 2031-04-02.");
  const [summary] = await writeDays(usage, await openRecord().items(), zone, [day]);
  console.log(JSON.stringify(summary, null, 2));
}

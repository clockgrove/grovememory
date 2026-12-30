import { assessments } from "./acted.ts";
import { dayIn } from "./days.ts";
import type { Item } from "./items.ts";
import { readingsOf } from "./readings.ts";
import type { Event } from "./usage.ts";

export const WEEK = 7 * 86400000;
export interface Moment {
  session: string;
  decision: string;
  held: boolean;
  good: boolean;
}

export function rates(rows: readonly Moment[]) {
  const held = rows.filter((row) => row.held);
  const told = rows.filter((row) => !row.held);
  const share = (some: Moment[]) => some.filter((row) => row.good).length / some.length;
  const T = share(told),
    W = share(held);
  const enough = held.length >= 20 && told.length >= 40;
  return {
    told: told.length,
    held: held.length,
    T: T >= 0 ? T : null,
    W: W >= 0 ? W : null,
    hardly: enough && W >= 0.9,
    share: enough && W < 0.9 ? Math.max(0, (T - W) / (1 - W)) : null,
  };
}

// Under the null, a row contributes its centred outcome times its arm weight.
// Sum influences before squaring within each cluster. Keep both dimensions
// and at least the independent variance, even with few distinct clusters.
export function statistic(rows: readonly Moment[]) {
  const { T, W, told, held } = rates(rows);
  if (T === null || W === null) return 0;
  const p = (T * told + W * held) / rows.length;
  const variance = (key: "decision" | "session") => {
    const sums = new Map<string, number>();
    for (const row of rows) {
      const weight = row.held ? -1 / held : 1 / told;
      const id = row[key];
      sums.set(id, (sums.get(id) ?? 0) + weight * (Number(row.good) - p));
    }
    if (sums.size < 2) return Infinity;
    return ([...sums.values()].reduce((a, b) => a + b * b, 0) * sums.size) / (sums.size - 1);
  };
  const independent = p * (1 - p) * (1 / told + 1 / held);
  const sessions = variance("session");
  const decisions = variance("decision");
  const v = Math.max(independent, sessions, decisions, sessions + decisions - independent);
  return v ? (T - W) / Math.sqrt(v) : 0;
}

export const looks = [
  [4, 3.47],
  [8, 2.45],
  [12, 2],
] as const;

export function evidence(events: readonly Event[], items: readonly Item[] = []) {
  const { nowOf } = readingsOf(items);
  const readings = assessments(events, nowOf, items);
  const key = (session: string, id: string) => session + " " + id;
  const closed = new Map(
    readings
      .filter((r) => r.corrected || r.answer !== "unrelated")
      .map((r) => [key(r.session, r.subject), r]),
  );
  const restrictions = new Set(
    items.flatMap((i) => (i.kind === "decision" && i.holdsBack ? [i.id] : [])),
  );
  // The draw records assignment. Later hook and tool answers record actual exposure.
  const told = new Map<string, string>();
  const ends = new Map<string, string>();
  let current: string | undefined;
  for (const e of events) {
    if (e.kind !== "told" && e.kind !== "served" && e.kind !== "searched") continue;
    if (e.kind === "told" && e.comparisonOff && current && !ends.has(current))
      ends.set(current, e.at);
    if (e.kind === "told")
      for (const draw of e.draws ?? []) {
        if (current && current !== draw.run && !ends.has(current)) ends.set(current, e.at);
        current = draw.run;
      }
    if (!e.session) continue;
    const ids =
      e.kind === "searched"
        ? e.hits
        : e.kind === "served"
          ? [...e.decisions, ...e.others]
          : (e.decisions ?? []);
    for (const id of ids) {
      const decision = nowOf(id);
      if (!decision) continue;
      const pair = key(e.session, decision);
      if (!told.has(pair) || told.get(pair)! > e.at) told.set(pair, e.at);
    }
  }
  const stops: string[] = [];
  const rows = [];
  let latest: string | undefined;
  let loss = "",
    breach = "";
  const seen = new Set<string>();
  for (const e of events) {
    if (e.kind === "assessment" && e.restriction) restrictions.add(nowOf(e.subject) ?? e.subject);
    if (e.kind === "assessment" && e.loss) {
      stops.push(e.at);
      if (e.at > loss) loss = e.at;
    }
    if (e.kind === "ignored" && e.result === "yes" && e.decision && restrictions.has(e.decision)) {
      stops.push(e.at);
      if (e.at > breach) breach = e.at;
    }
    if (e.kind !== "told") continue;
    for (const draw of e.draws ?? []) {
      if (draw.run) latest = draw.run;
      const decision = nowOf(draw.decision);
      if (!decision) continue;
      if (draw.reason === "holdsBack") restrictions.add(decision);
      const pair = key(e.session, decision);
      if (!draw.eligible || seen.has(pair)) continue;
      // Expanding a mixed brief can push a control past the room limit.
      if (!(draw.run && draw.holdBack) && !e.decisions?.includes(draw.decision)) continue;
      seen.add(pair);
      const r = closed.get(pair);
      if (!r || r.at <= e.at || (!r.corrected && r.answer !== "by" && r.answer !== "against"))
        continue;
      const first = told.get(pair);
      if (draw.run && draw.holdBack && first && first <= r.at) continue;
      rows.push({
        session: e.session,
        decision,
        at: r.at,
        run: draw.run,
        low: draw.cost === "low",
        held: draw.holdBack,
        good: r.answer === "by" && !r.corrected,
      });
    }
  }
  for (const r of readings)
    if ((r.corrected || r.answer === "against") && restrictions.has(r.subject)) {
      stops.push(r.at);
      if (r.at > breach) breach = r.at;
    }
  const stop = (run: string) =>
    loss >= run
      ? "The memory caused a loss"
      : breach >= run
        ? "A session broke a restriction"
        : undefined;
  const counted = rows.filter(({ run, at }) => {
    if (!run) return true;
    const end = ends.get(run);
    return (!end || at < end) && !stops.some((time) => time >= run && time < at);
  });
  return { latest, rows: counted, closed, stop };
}

export function chanceFor(weekly: number, target = 5) {
  return weekly > 0 ? Math.min(0.5, target / weekly) : 0.5;
}

export function benefitOf(
  events: readonly Event[],
  items: readonly Item[],
  at: string,
  zone: string,
) {
  const now = Date.parse(at);
  const { latest, rows, stop } = evidence(
    events.filter((e) => e.at <= at),
    items,
  );
  const study = rows.filter((r) => r.run === latest);
  const sample = study.filter((r) => Date.parse(r.at) > now - (latest ? 26 : 4) * WEEK);
  const result = rates(sample);
  const reason = latest && stop(latest);
  let benefit: "unknown" | "shown" | "hurt" = "unknown";
  let shownOn: string | undefined;
  if (latest && !reason)
    for (const [week, limit] of looks) {
      const end = Date.parse(latest) + week * WEEK;
      if (now < end) break;
      const z = statistic(study.filter((r) => Date.parse(r.at) <= end));
      if (z > limit) {
        benefit = "shown";
        shownOn = dayIn(zone, new Date(end).toISOString());
        break;
      }
      if (z < -limit) {
        benefit = "hurt";
        break;
      }
    }
  const recent = sample.filter((r) => Date.parse(r.at) > now - 4 * WEEK);
  const weekly = recent.length / 4;
  const lowWeekly = recent.filter((r) => r.low).length / 4;
  const balanced = result.held && result.told ? Math.abs(statistic(sample)) < 2 : null;
  const report = {
    ...result,
    share: latest ? result.share : null,
    hardly: !!latest && result.hardly,
    weekly,
    lowWeekly,
    balanced,
    active: !!latest,
    run: latest,
    reason,
    benefit,
  };
  return {
    benefit,
    shownOn,
    report,
    cases: latest
      ? sample.map((r) => ({
          id: r.decision,
          decision: r.decision,
          day: dayIn(zone, r.at),
          good: r.good,
          held: r.held,
        }))
      : [],
  };
}

import { benefitOf } from "./benefit.ts";
import { daysBefore } from "./days.ts";
import type { Item } from "./items.ts";
import { type Case, DAY, scoreCases } from "./score-cases.ts";
import { comparison, FORMULA, partsOf, type Point, weekOf } from "./score-summary.ts";
import type { Event } from "./usage.ts";

export { FORMULA, type Point, segmentsOf, silentScore, weekOf } from "./score-summary.ts";

export interface Helps {
  report?: ReturnType<typeof benefitOf>["report"];
  cases: readonly (Case & { held?: boolean })[];
  benefit: "unknown" | "shown" | "hurt";
  shownOn?: string;
}

interface Inputs {
  at: string;
  zone: string;
  heard?: string;
  helps?: Helps;
  history?: readonly Point[];
}

// Keep ids and outcomes only. Decision text comes from the current record.
function examples(cases: readonly Case[]) {
  return cases
    .filter((one) => one.decision)
    .toSorted((a, b) => Number(a.good) - Number(b.good) || b.day.localeCompare(a.day))
    .slice(0, 3);
}

const bandOf = (value: number) =>
  value >= 80 ? "Strong" : value >= 60 ? "Helping" : value >= 40 ? "Unproven" : "Needs care";

// Draw the same days for all parts. The earlier eight weeks contribute only
// to Right. Drawing those separately keeps each window its original length.
function rangeOf(
  today: string,
  parts: { cases: readonly Case[]; weight: number }[],
  ceiling: number,
  measured?: Helps["cases"],
) {
  const days = Array.from({ length: 84 }, (_, i) => daysBefore(today, i));
  const rows = parts.map(({ cases, weight }) => {
    const groups = Map.groupBy(cases, (one) => one.day);
    return {
      weight,
      counts: days.map((day) => {
        const all = groups.get(day) ?? [];
        return { good: all.filter((one) => one.good).length, total: all.length };
      }),
    };
  });
  // A fixed seed makes identical evidence give identical bounds.
  let seed = 1;
  const draw = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((n * seed) / 2 ** 32);
  };
  const byDay = measured && Map.groupBy(measured, (row) => row.day);
  const comparisonDays =
    byDay && Array.from({ length: 182 }, (_, i) => byDay.get(daysBefore(today, i)) ?? []);
  const totals: number[] = [];
  for (let i = 0; i < 1000; i++) {
    const sample = days.map((_, n) => (n < 28 ? draw(28) : 28 + draw(56)));
    let sum = 0;
    for (const { weight, counts } of rows) {
      let good = 0,
        total = 0;
      for (const index of sample) {
        const row = counts[index];
        if (row) {
          good += row.good;
          total += row.total;
        }
      }
      if (!total) {
        sum = NaN;
        break;
      }
      sum += (weight * good) / total;
    }
    if (comparisonDays) {
      let held = 0,
        told = 0,
        byHeld = 0,
        byTold = 0;
      for (let n = 0; n < 182; n++) {
        const index = sample[n] ?? 84 + draw(98);
        for (const one of comparisonDays[index]!) {
          if (one.held) {
            held++;
            byHeld += Number(one.good);
          } else {
            told++;
            byTold += Number(one.good);
          }
        }
      }
      if (!told || held === byHeld) continue;
      sum += 40 * Math.max(0, (byTold / told - byHeld / held) / (1 - byHeld / held));
    }
    if (Number.isFinite(sum)) totals.push(Math.min(ceiling, Math.round(sum)));
  }
  totals.sort((a, b) => a - b);
  const low = totals[Math.floor(totals.length * 0.05)];
  const high = totals[Math.floor(totals.length * 0.95)];
  return low === undefined || high === undefined ? null : { low, high };
}

export type Score = ReturnType<typeof score>;

/** No clock or storage reads. Dates and previously published points are inputs. */
export function score(
  events: readonly Event[],
  items: readonly Item[],
  { at, zone, heard, helps, history = [] }: Inputs,
) {
  const {
    today,
    right,
    safe,
    fresh,
    breaches,
    holdCases,
    failure,
    heard: last,
  } = scoreCases(events, items, at, zone);
  const week = weekOf(today);
  const since = daysBefore(today, 27);
  if (!helps && events.some((e) => e.kind === "told" && e.draws?.length))
    helps = benefitOf(events, items, at, zone);
  const report = helps?.report;
  const help = report
    ? helps!.cases
    : (helps?.cases.filter((one) => one.day >= since && one.day <= today) ?? []);
  const parts = partsOf(help, right, safe, fresh);
  if (report) {
    parts.helps.share = report.share;
    parts.helps.points = report.share === null ? null : 40 * report.share;
  }
  const enough =
    parts.right.points !== null && parts.safe.points !== null && parts.fresh.points !== null;
  const outOf = !enough ? null : parts.helps.points === null ? (60 as const) : (100 as const);
  const sign = [heard, last]
    .filter((s): s is string => !!s)
    .sort()
    .at(-1);
  const weak = Object.entries(parts).find(
    ([, one]) => one.points !== null && one.points < one.weight / 2,
  );
  const limit = failure
    ? { max: 39, reason: failure }
    : !sign || Date.parse(at) - Date.parse(sign) >= DAY
      ? { max: 39, reason: "silent" }
      : breaches.length
        ? { max: 39, reason: "broken hold" }
        : helps?.benefit === "hurt"
          ? { max: 39, reason: "hurt" }
          : helps?.benefit !== "shown"
            ? { max: 59, reason: "benefit unknown" }
            : weak
              ? { max: 59, reason: weak[0] }
              : null;
  const ceiling = limit?.max ?? 100;
  const total = Object.values(parts).reduce((n, p) => n + (p.points ?? 0), 0);
  const value = outOf === null ? null : Math.min(ceiling, Math.round(total));
  const range =
    outOf === null
      ? null
      : rangeOf(
          today,
          [
            { cases: right, weight: 25 },
            { cases: safe, weight: 20 },
            { cases: fresh, weight: 15 },
            ...(outOf === 100 && !report ? [{ cases: help, weight: 40 }] : []),
          ],
          ceiling,
          outOf === 100 && report ? help : undefined,
        );
  return {
    ...(report && { comparison: report }),
    examples: {
      helps: examples(help.map((one) => ({ ...one, decision: one.decision ?? one.id }))),
      right: examples(right),
      safe: examples(safe),
      fresh: examples(fresh.map((one) => ({ ...one, decision: one.id }))),
    },
    ...(helps?.shownOn && { shownOn: helps.shownOn }),
    version: FORMULA,
    day: today,
    week,
    parts,
    breaches,
    ...(holdCases.length && { holdCases }),
    limit,
    value,
    outOf,
    state: outOf === null ? "none" : outOf === 60 ? "so far" : "full",
    band: value !== null && outOf === 100 ? bandOf(value) : null,
    range,
    change: value !== null && outOf !== null ? comparison(history, week, value, outOf) : null,
  };
}

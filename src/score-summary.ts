import { daysBefore } from "./days.ts";
import type { Case } from "./score-cases.ts";
import type { Published } from "./score-history.ts";
import type { Score } from "./score.ts";

export const FORMULA = 1;
export interface Point {
  week: string;
  version: number;
  value: number;
  outOf: 60 | 100;
  range?: { low: number; high: number } | null;
  shownOn?: string;
}
export const weekOf = (day: string) => daysBefore(day, Temporal.PlainDate.from(day).dayOfWeek - 1);

const minimum = 20;
function part(cases: readonly Case[], weight: number) {
  const count = cases.length;
  const good = cases.filter((one) => one.good).length;
  const share = count ? good / count : null;
  return {
    weight,
    count,
    good,
    share,
    points: count >= minimum && share !== null ? share * weight : null,
    ids: cases.map((one) => one.id),
  };
}

export function partsOf(help: readonly Case[], right: Case[], safe: Case[], fresh: Case[]) {
  return {
    helps: part(help, 40),
    right: part(right, 25),
    safe: part(safe, 20),
    fresh: part(fresh, 15),
  };
}

// Apply the ceiling in display order, including a live silence limit.
// Rounding a fractional total alone never creates a hatched region.
export function segmentsOf(result?: Score) {
  const parts = result?.parts ?? partsOf([], [], [], []);
  const total = Object.values(parts).reduce((sum, p) => sum + (p.points ?? 0), 0);
  let remaining =
    result?.value != null && Math.round(total) > result.value ? result.value : Infinity;
  function segment({ weight, count, points, good }: ReturnType<typeof part>) {
    const solid = Math.min(remaining, points ?? 0);
    remaining -= solid;
    return {
      weight,
      count,
      good,
      points,
      solid,
      minimum,
      progress:
        points === null
          ? weight === 40 && result?.comparison
            ? Math.min(result.comparison.told / 40, result.comparison.held / 20, 1)
            : count / minimum
          : points / weight,
    };
  }
  return {
    helps: segment(parts.helps),
    right: segment(parts.right),
    safe: segment(parts.safe),
    fresh: segment(parts.fresh),
  };
}

export function comparison(history: readonly Point[], week: string, value: number, outOf: number) {
  const from = daysBefore(week, 28);
  const previous = history.find((one) => one.week === from);
  if (
    !previous ||
    previous.outOf !== outOf ||
    history.some((one) => one.week >= from && one.week <= week && one.version !== FORMULA)
  )
    return null;
  const change = value - previous.value;
  return Math.abs(change) >= (outOf === 60 ? 4 : 12) ? change : "About the same";
}

// The feeder cannot see the owner's checks. Apply their gate to the published
// score on the page, before drawing segments or looking up example decisions.
export function withoutHelps({ shownOn: _, ...score }: Published): Published {
  const lines = score.lines.map((line) => line.filter((point) => point.outOf === 60));
  const { right, safe, fresh } = score.parts;
  const parts = { ...score.parts, helps: part([], 40) };
  const examples = { ...score.examples, helps: [] };
  const limit = score.limit?.max === 39 ? score.limit : { max: 59, reason: "benefit unknown" };
  const value =
    right.points === null || safe.points === null || fresh.points === null
      ? null
      : Math.min(limit.max, Math.round(right.points + safe.points + fresh.points));
  return {
    ...score,
    ...(score.comparison?.active && {
      comparison: {
        ...score.comparison,
        share: null,
        hardly: false,
        T: null,
        W: null,
        balanced: null,
        benefit: "unknown" as const,
      },
    }),
    lines,
    parts,
    examples,
    limit,
    value,
    outOf: value === null ? null : 60,
    state: value === null ? "none" : "so far",
    band: null,
    range: score.outOf === 60 ? score.range : null,
    change: value === null ? null : comparison(lines.flat(), score.week, value, 60),
  };
}

// A disconnected computer cannot publish a new summary. Apply the live
// safety ceiling without recalculating parts or changing the weekly line.
export function silentScore(score: Score & { lines: Point[][] }, today: string) {
  const value = score.value === null ? null : Math.min(39, score.value);
  const { range } = score;
  return {
    ...score,
    value,
    limit: { max: 39, reason: "silent" },
    band: score.band ? "Needs care" : null,
    change:
      value !== null && score.outOf !== null
        ? comparison(score.lines.flat(), weekOf(today), value, score.outOf)
        : null,
    range: range && { low: Math.min(39, range.low), high: Math.min(39, range.high) },
  };
}

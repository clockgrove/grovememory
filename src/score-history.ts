import { benefitOf } from "./benefit.ts";
import { dayIn } from "./days.ts";
import type { Item } from "./items.ts";
import { FORMULA, type Helps, type Point, type Score, score } from "./score.ts";
import type { Storage } from "./storage.ts";
import type { Event } from "./usage.ts";

export interface Published extends Score {
  /** Separate lines for different formulas. */
  lines: Point[][];
}

interface Cache {
  zone: string;
  taps: string[];
  published: Published;
}

function linesOf(points: Point[]) {
  const lines: Point[][] = [];
  for (const point of points) {
    const last = lines.at(-1);
    if (last && last[0]?.version === point.version) last.push(point);
    else lines.push([point]);
  }
  return lines;
}

/** Only the feeder writes these, beside the rebuildable daily files. A full
 * rebuild never invents earlier scores from what is known today. */
export async function publishScore(
  storage: Storage,
  events: readonly Event[],
  items: readonly Item[],
  zone: string,
  at: string,
  helps?: Helps,
): Promise<Published> {
  const day = dayIn(zone, at);
  const path = "scores/current.json";
  const saved = await storage.read(path);
  const cache: Cache | undefined = saved && JSON.parse(saved);
  const gone = new Set(items.flatMap((one) => (one.kind === "retraction" ? [one.item] : [])));
  const affected = new Set(
    items.flatMap((one) =>
      one.kind === "correction" && one.says !== "still true" ? [one.of] : [],
    ),
  );
  for (const id of cache?.published.parts.fresh.ids ?? []) affected.add(id);
  const taps = items
    .flatMap((one) =>
      ((one.kind === "correction" && (one.sampled || affected.has(one.of))) ||
        (one.kind === "wording" && one.sampled)) &&
      !gone.has(one.id)
        ? [one.id]
        : [],
    )
    .sort();
  if (
    !helps &&
    cache &&
    cache.zone === zone &&
    cache.published.version === FORMULA &&
    cache.published.examples &&
    cache.published.day === day &&
    taps.join(" ") === cache.taps.join(" ") &&
    !events.some((one) => one.kind === "opened" && cache.published.breaches.includes(one.message))
  ) {
    const previous = cache.published.comparison;
    const draws = events.some((e) => e.kind === "told" && e.draws?.length);
    if (!draws && !previous) return cache.published;
    if (draws) {
      if (
        previous &&
        !previous.active &&
        !events.some((e) => e.kind === "told" && e.draws?.some((draw) => draw.run))
      )
        return cache.published;
      helps = benefitOf(events, items, at, zone);
      if (
        previous &&
        previous.run === helps.report?.run &&
        previous.reason === helps.report?.reason
      )
        return cache.published;
    }
  }

  const history: Point[] = [];
  for (const file of await storage.list("scores/weeks")) {
    const text = await storage.read(file);
    if (text) history.push(JSON.parse(text));
  }
  const result = score(events, items, { zone, at, history, heard: at, helps });
  const { week, version, value, outOf } = result;
  if (value !== null && outOf !== null && !history.some((one) => one.week === week)) {
    const point: Point = {
      week,
      version,
      value,
      outOf,
      range: result.range,
      ...(result.shownOn && { shownOn: result.shownOn }),
    };
    const file = `scores/weeks/${week}.json`;
    if (await storage.create(file, JSON.stringify(point))) history.push(point);
    else {
      const saved = await storage.read(file);
      if (saved) history.push(JSON.parse(saved));
    }
  }
  const published = { ...result, lines: linesOf(history) };
  await storage.replace(path, JSON.stringify({ zone, taps, published }));
  return published;
}

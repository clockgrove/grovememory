/**
 * A provisional reading during import gives way to the reading in time order. A reading without
 * the session's reply gives way to one with it. References follow the matching decision through
 * these changes and any manual reread, regardless of the order in which the items arrived.
 */
import { asDecision, wordings } from "./owner.ts";
import type { Decision, Evidence, Item, Reading } from "./items.ts";

/** An early reading while older history is still being imported. */
export const liveOf = (message: string) => `${message}-first-live`;
export const isLive = ({ id, message }: Reading) => id === liveOf(message);

export const idOf = (stem: string, n: number) => `${stem}-d${n + 1}`;
/** What the ids of a reading's decisions begin with. */
export const stemOf = ({
  id,
  message,
  after,
  first,
  replaces,
}: Pick<Reading, "id" | "message" | "after" | "first" | "replaces">) =>
  after === undefined && !first && !replaces ? message : id;

/** Whether it is what a message settles by all that is known of it, and no correction made it. */
export const isWhole = ({ first, after }: Reading) => !first && after === undefined;

/** Empty readings for scripts and rewinds rule out the source itself, even in a shuffled copy. */
export const SCRIPT = "not-mine";
export const REWOUND = "antigravity-rewind";
export const excludedReading = (one: Reading) => one.by === SCRIPT || one.by === REWOUND;
export const scriptMessages = (items: readonly Item[]) =>
  new Set(
    items.flatMap((one) => (one.kind === "reading" && excludedReading(one) ? [one.message] : [])),
  );

export interface Readings {
  /** Without the readings that another took the place of, and with what names them put right. */
  items: readonly Item[];
  /** The decision that stands for this one now. Undefined when a later reading found none. */
  nowOf(id: string): string | undefined;
}

export function readingsOf(every: readonly Item[]): Readings {
  const items = every.some((one) => one.kind === "addition")
    ? every.map((one) => (one.kind === "addition" ? asDecision(one) : one))
    : every;
  const readings = items.filter((item) => item.kind === "reading");
  const whole = new Set(readings.filter(isWhole).map(({ message }) => message));
  const replaced = new Map(
    readings.flatMap(({ message, replaces }) =>
      (replaces ?? []).map((id) => [id, message] as const),
    ),
  );
  const caughtUp = new Set(
    readings.filter((one) => one.first && !isLive(one)).map(({ message }) => message),
  );
  const manual = new Set(readings.filter((one) => one.replaces).map((one) => one.message));
  const scripts = scriptMessages(readings);
  const gone = new Set(scripts);
  const withdrawn = new Set<string>();
  if (scripts.size) {
    for (const item of items) {
      if (item.kind === "decision" && scripts.has(item.message)) {
        withdrawn.add(item.id);
        gone.add(item.id);
      }
      if (item.kind === "reading" && scripts.has(item.message) && !excludedReading(item))
        gone.add(item.id);
    }
  }
  const raced = new Set<string>();
  for (const one of readings) {
    const superseded = replaced.get(one.id) === one.message;
    // A feeder can finish catching up or reading a reply after a manual replacement.
    // It must never displace the manual match, in either arrival order.
    const concurrent =
      !superseded &&
      ((isWhole(one) && !one.replaces && manual.has(one.message)) ||
        (one.first && !isLive(one) && replaced.get(liveOf(one.message)) === one.message));
    const earlier =
      one.first && (whole.has(one.message) || (isLive(one) && caughtUp.has(one.message)));
    if (!superseded && !concurrent && !earlier) continue;
    gone.add(one.id);
    for (const n of one.decisions.keys()) {
      const id = idOf(stemOf(one), n);
      gone.add(id);
      if (concurrent) raced.add(id);
    }
  }
  if (!gone.size) return { items, nowOf: (id) => id };

  const now = new Map(
    items.flatMap((item) =>
      item.kind === "decision" && !raced.has(item.id)
        ? (item.was ?? []).map((id) => [id, item.id] as const)
        : [],
    ),
  );
  // A later message may already point at a concurrent reading. Go back through
  // its match to the common predecessor, then forward to the manual reading.
  if (raced.size) {
    for (const item of items) {
      if (item.kind !== "decision" || !raced.has(item.id)) continue;
      const prior = item.was?.find((id) => now.has(id) || raced.has(id));
      if (prior) now.set(item.id, prior);
    }
  }
  // Keep a sentence the owner fixed even if a later reading missed it. Redirect
  // references to its match back to the original id and scope.
  const fixed = wordings(items);
  for (const id of fixed.keys()) {
    if (withdrawn.has(id)) continue;
    if (!gone.delete(id)) continue;
    let next = now.get(id);
    now.delete(id);
    while (next && !fixed.has(next) && now.get(next) !== id) {
      const later = now.get(next);
      gone.add(next);
      now.set(next, id);
      next = later;
    }
  }
  const nowOf = (id: string) => {
    // Follow live -> first -> whole -> manual and any further readings, even in a shuffled copy.
    for (let n = 0; gone.has(id); n++) {
      const next = now.get(id);
      if (!next || n >= now.size) return undefined;
      id = next;
    }
    return id;
  };
  const does = (all: Decision["does"]) => {
    const found = new Map<string, Decision["does"][number]>();
    for (const one of all) {
      const to = nowOf(one.to);
      if (to !== undefined && !found.has(to)) found.set(to, { ...one, to });
    }
    return [...found.values()];
  };
  const shows = (all: Evidence["shows"]) =>
    all.flatMap((one) => {
      if (one.shownBy && scripts.has(one.shownBy.message)) return [];
      const decision = nowOf(one.decision);
      return decision === undefined ? [] : [{ ...one, decision }];
    });
  return {
    nowOf,
    items: items.flatMap((item): Item[] => {
      if (gone.has(item.id)) return [];
      if (item.kind === "decision") {
        const { rule, follows, questions } = item;
        if (!rule && !follows && !questions && !item.does.some(({ to }) => gone.has(to)))
          return [item];
        const current = { ...item, does: does(item.does) };
        if (rule?.target) current.rule = { ...rule, target: nowOf(rule.target) };
        if (follows) {
          const rule = nowOf(follows.rule);
          const change = nowOf(follows.change);
          if (!rule || !change) return [];
          current.follows = { ...follows, rule, change };
        }
        if (questions)
          current.questions = questions.flatMap((one) => {
            const rule = nowOf(one.rule);
            const to = nowOf(one.to);
            return rule && to ? [{ ...one, rule, to }] : [];
          });
        return [current];
      }
      if (
        item.kind === "evidence" &&
        item.shows.some(
          ({ decision, shownBy }) =>
            gone.has(decision) || (shownBy && scripts.has(shownBy.message)),
        )
      )
        return [{ ...item, shows: shows(item.shows) }];
      if (item.kind === "retraction" && gone.has(item.item)) {
        const target = nowOf(item.item);
        return target === undefined ? [] : [{ ...item, item: target }];
      }
      if (item.kind === "correction" && gone.has(item.of)) {
        const of = nowOf(item.of);
        return of === undefined ? [] : [{ ...item, of }];
      }
      return [item];
    }),
  };
}

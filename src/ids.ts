/** Short forms of ids, for the tools to show and take, and what the id of a session can be. */

/** How many characters more than it needs today a short id's beginning has, so it stays the only one a while. */
const SPARE = 4;
/** Between the beginning and the end of a short id. No id has it. */
const GAP = "..";

const sameStart = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
};
const sameEnd = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a.at(-1 - n) === b.at(-1 - n)) n++;
  return n;
};

/**
 * A short form of an id, which `findIds` takes back to it alone among `ids`: a beginning that no
 * other has, or, where ids differ only after their last `-` as the decisions of one message do, a
 * beginning that tells the message and an end that tells the decision, with `..` between. The
 * shorter of the two, and the whole id when neither is shorter.
 *
 * The ids are sorted once. A form is worked out when it is asked for, from the id's neighbours in
 * that order and the ids that begin as it does up to its last `-`.
 */
export function shortIds(ids: readonly string[]): (id: string) => string {
  const sorted = [...new Set(ids)].sort();
  const short = new Map<string, string>();
  const form = (id: string) => {
    let at = 0;
    for (let high = sorted.length - 1; at < high; ) {
      const middle = (at + high) >> 1;
      if ((sorted[middle] ?? "") < id) at = middle + 1;
      else high = middle;
    }
    if (sorted[at] !== id) return id;
    /** How far the id at a place begins as this one does: 0 past either end. */
    const alike = (place: number) => sameStart(id, sorted[place] ?? "");
    /** Past the agent's name and a time, which soon begin many ids in a new record. */
    const name = /^[a-z]+-(?:[\da-f]{8}(?=-[\da-f]{4}-7))?/.exec(id)?.[0].length ?? 0;
    const begins = (from: number) => Math.min(Math.max(from, name) + 1 + SPARE, id.length);
    let best = id;
    // A beginning alone: those that begin most like it are beside it.
    const beside = Math.max(alike(at - 1), alike(at + 1));
    if (beside < id.length) best = id.slice(0, begins(beside));
    // A beginning and an end: the ids like it up to its last `-` are in one run around it.
    const stem = id.lastIndexOf("-") + 1;
    let [low, high] = [at, at];
    while (alike(low - 1) >= stem && low > 0) low--;
    while (alike(high + 1) >= stem && high < sorted.length - 1) high++;
    if (stem > 0 && high > low) {
      const outside = Math.max(alike(low - 1), alike(high + 1));
      let end = 1;
      for (let place = low; place <= high; place++)
        if (place !== at) end = Math.max(end, sameEnd(id, sorted[place] ?? "") + 1);
      const begin = Math.min(begins(outside), stem);
      const both = `${id.slice(0, begin)}${GAP}${id.slice(-end)}`;
      if (begin > outside && begin + end <= id.length && both.length < best.length) best = both;
    }
    return best;
  };
  return (id) => {
    const made = short.get(id) ?? form(id);
    short.set(id, made);
    return made;
  };
}

/** The ids that a whole id, a unique beginning of one, or a short form from `shortIds` names. */
export function findIds(ids: readonly string[], given: string): string[] {
  if (ids.includes(given)) return [given];
  const [begin = "", ...rest] = given.split(GAP);
  const end = rest.join(GAP);
  return ids.filter(
    (id) => id.length >= begin.length + end.length && id.startsWith(begin) && id.endsWith(end),
  );
}

/** What holds, shortened: a line that stands in for the decisions it names. */

/** Whether it can be the name of a file. An id from a log can be anything. */
export const isSessionId = (text: unknown): text is string =>
  typeof text === "string" && /^[A-Za-z0-9][\w-]*$/.test(text);

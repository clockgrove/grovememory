/**
 * What the record says holds, now or at a past time. Pure functions over the items.
 *
 * A past time is about when the person said things: a decision or an evidence about later words does
 * not show at all. A retraction counts at every time, and so does a correction that says what a
 * decision was. Time limits and staleness depend on `now` or the past time asked about.
 */
import { byTime, inOrder } from "./order.ts";
import { corrected } from "./corrections.ts";
import { agreed } from "./doubt.ts";
import {
  type Access,
  type Correction,
  type DayOnGitHub,
  type Decision,
  type Evidence,
  type Item,
  type Kind,
  type Message,
  Time,
} from "./items.ts";
import { readingsOf } from "./readings.ts";
import { permissionScope, wordingFor } from "./owner.ts";
import { entriesOf } from "./threads.ts";

/**
 * For how many days a decision that waits is listed after the last word or evidence that
 * it still does.
 */
const GOOD_FOR_DAYS = 3;
const DAY = 24 * 60 * 60 * 1000;

type Shown = Evidence["shows"][number] & {
  /** When the entry that shows it was written. Without one, the end of what was read. */
  at: string;
  /** What shows it. What GitHub shows has a link. */
  entry?:
    | { at: string; whose: "person" | "session" | "github"; words: string; link?: string }
    | undefined;
};

/** How a decision stands, with what made it so. */
export interface Standing {
  decision: Decision;
  wording?: { id: string; previous: string[] };
  message: Message;
  /**
   * - `holds`: it is listed.
   * - `leaning`, `once`: it was never more than that.
   * - `again`: it only says an earlier one again, and that one has its date.
   * - `replaced`, `ended`: by the person's later decision `by`, or ended by `correction`.
   * - `happened`: its event has happened, as `shown` tells, and it leaves nothing to do.
   * - `stale`: nothing has told for some days whether its event has happened, or what is due is done.
   * - `unsure`: readers could not tell whether it is over.
   */
  state:
    | "holds"
    | "leaning"
    | "once"
    | "again"
    | "replaced"
    | "ended"
    | "happened"
    | "stale"
    | "unsure";
  /** It holds something back, and is stale or unsure: it stays listed with a caution. */
  askFirst: boolean;
  /** When the person last said it. */
  confirmedAt: string;
  /** The later decision that repeats, replaces or ends it, or that may, and what it does to it. */
  by?: Decision;
  /** For a replacement, when the new decision was made or chosen again by a tap. */
  replacedAt?: string;
  how?: Decision["does"][number]["how"];
  /** The earlier ones it took the place of, newest first. */
  before: Decision[];
  /** Effective targets it ended or put in doubt without taking their place. */
  affected?: Decision[];
  /** Messages that confirmed this decision by saying it again. */
  repeats?: string[];
  /** From when something can show that what it waits for has happened: from their last word, or since. */
  since: string;
  /** What shows that its event has happened, when what it says to do then is still to be done. */
  due?: Shown | undefined;
  /** The last evidence about it. */
  shown?: Shown;
  /** The person's last word on it that they gave with a tap. */
  correction?: Correction;
}

/** Follow repeats and replacements. A decision that ends another does not take its place. */
export function lineFrom(all: ReadonlyMap<string, Standing>, id: string): Standing[] {
  const line: Standing[] = [];
  let one = all.get(id);
  while (one) {
    line.push(one);
    if (!one.by || (one.state !== "again" && one.state !== "replaced")) break;
    one = all.get(one.by.id);
  }
  return line;
}

/**
 * GitHub's answers on who can push to each repository, the oldest first, by what the ids of its days
 * begin with.
 */
export const answersOn = (items: readonly Item[]): ReadonlyMap<string, Access[]> =>
  Map.groupBy(of(items, "access").sort(inOrder), ({ repository }) => repository);

/**
 * Whether what a repository showed counts, by the answer in force when it was read. For what was read
 * before any answer that is the first one, and until there is one it counts.
 */
export const countedWhenRead = (answers: readonly Access[] = [], readAt: string) =>
  (answers.findLast(({ saidAt }) => saidAt <= readAt) ?? answers[0])?.push !== false;

/** Whether it is on the list of what holds. */
export const isListed = ({ state, askFirst }: Standing) => state === "holds" || askFirst;

/** How every decision stands, by its id: at the time `at`, or as of `now`. */
export function standings(
  items: readonly Item[],
  { at, now = new Date().toISOString() }: { at?: string | undefined; now?: string } = {},
): Map<string, Standing> {
  const until = at === undefined ? undefined : Time.parse(at);
  return byTheClock(bySaying(items, until), until ?? now);
}

/**
 * How every decision stands as of `now`, and from each later time on at which the clock alone will
 * change that, when nothing more is said.
 */
export function* standingsOnward(items: readonly Item[], now: string) {
  const said = bySaying(items);
  const times = [...said.values()].flatMap((one) => {
    const change = clockChange(one);
    return change && change.at > now ? [change.at] : [];
  });
  for (const from of [now, ...[...new Set(times)].sort()]) {
    const copy = new Map([...said].map(([id, one]) => [id, { ...one }]));
    yield { from, all: byTheClock(copy, from) };
  }
}

/** How they stand by all that was said and shown, before the clock counts. */
function bySaying(
  every: readonly Item[],
  until?: string,
  withdrawn?: Set<string>,
): Map<string, Standing> {
  const { items } = readingsOf(every);
  const gone = new Set(of(items, "retraction").map(({ item }) => item));
  const messages = new Map(
    of(items, "message")
      .filter(({ saidAt }) => until === undefined || saidAt <= until)
      .map((message) => [message.id, message]),
  );
  const all = new Map<string, Standing>();
  const { was, isMoot, taps } = corrected(items);
  const wordingOf = wordingFor(items);
  const scope = permissionScope(items);
  for (const saved of of(items, "decision").sort(inOrder)) {
    const original = scope(saved);
    const wording = wordingOf(original);
    const read = wording ? { ...original, text: wording.text } : original;
    const message: Message | undefined =
      read.message === read.id && (until === undefined || read.saidAt <= until)
        ? {
            kind: "message",
            id: read.id,
            saidAt: read.saidAt,
            receivedAt: read.receivedAt,
            text: read.words,
            session: "page",
            ...(Array.isArray(read.applies) && { project: read.applies[0] }),
          }
        : messages.get(read.message);
    const correction = was(read.id);
    if (!message || gone.has(read.id) || isMoot(read) || correction?.says === "wrong") continue;
    const { until: _, untilAt: __, ...rest } = read;
    const decision = correction ? { ...rest, lasts: "once" as const } : read;
    const { lasts, saidAt } = decision;
    const state = lasts === "once" || lasts === "leaning" ? lasts : "holds";
    all.set(decision.id, {
      ...{
        decision,
        message,
        state,
        askFirst: false,
        confirmedAt: saidAt,
        since: saidAt,
        before: [],
      },
      ...(wording && { wording }),
      ...(correction && { correction }),
    });
  }

  /** For one that is `still true`, from when something could show that it was due at the tap. */
  const dueFrom = new Map<string, string>();
  /** What a tap does to the entry it was on, which is the earlier one when that only says it again. */
  const correct = (tap: Correction) => {
    const line = lineFrom(all, tap.of);
    const [one, ...since] = line.slice(line.findIndex(({ state }) => state !== "again"));
    if (!one) return;
    one.correction = tap;
    if (tap.says === "outdated") {
      // What took its place is another entry, and stays.
      if (one.state !== "replaced" && one.state !== "once")
        Object.assign(one, { state: "ended", by: undefined, how: undefined });
      return;
    }
    const last = since.at(-1);
    const isGivenUp = [one, ...since.slice(0, -1)].some(({ how }) => how === "replaces");
    const kept = last && !isGivenUp ? last : one;
    const { lasts, id } = kept.decision;
    dueFrom.set(id, dueFrom.get(id) ?? kept.since);
    Object.assign(kept, {
      ...{ confirmedAt: tap.saidAt, since: tap.saidAt },
      ...{ state: "holds", by: undefined, how: undefined },
      // It was never more than an order or an idea, and is from now on.
      ...((lasts === "once" || lasts === "leaning") && {
        decision: { ...kept.decision, lasts: "standing" },
      }),
    });
    if (!last || kept === last) return;
    // As when they say it again: it is chosen anew, and what had replaced it makes way.
    for (const other of since)
      Object.assign(other, {
        state: "replaced",
        replacedAt: tap.saidAt,
        by: one.decision,
        how: "replaces",
      });
    one.before = [last.decision, ...last.before].filter(({ id }) => id !== one.decision.id);
  };

  const triggers = new Set<string>();
  const question = (id: string, change: Standing) => {
    const choice = lineFrom(all, id).at(-1);
    if (!choice || choice === change || choice.state !== "holds") return;
    (change.affected ??= []).push(choice.decision, ...choice.before);
    Object.assign(choice, { state: "unsure", askFirst: true, by: change.decision });
  };

  // The newer word wins, so one thing is done after another as they were said.
  const inTurn = [
    ...[...all.values()].map((newer) => ({ said: newer.decision, newer, tap: undefined })),
    ...taps
      .filter(({ saidAt }) => until === undefined || saidAt <= until)
      .map((tap) => ({ said: tap, newer: undefined, tap })),
  ].sort((a, b) => inOrder(a.said, b.said));
  for (const { newer, tap } of inTurn) {
    if (tap) correct(tap);
    if (!newer) continue;
    const { decision } = newer;
    const { follows, questions } = decision;
    if (follows) {
      triggers.add(follows.change);
      const rule = all.get(follows.rule);
      const change = all.get(follows.change);
      // A single use may have several independently checked consequences.
      const applies =
        rule?.state === "holds" ||
        (rule?.state === "ended" &&
          rule.by?.follows?.rule === follows.rule &&
          rule.by.follows.change === follows.change);
      const answer = follows.checked.length && agreed(follows.checked);
      if (
        !change ||
        change.state !== "holds" ||
        withdrawn?.has(follows.change) ||
        !applies ||
        decision.lasts !== "standing" ||
        answer !== "yes"
      ) {
        all.delete(decision.id);
        if (
          answer === "unclear" &&
          change?.state === "holds" &&
          applies &&
          !withdrawn?.has(follows.change)
        )
          for (const { to, how } of decision.does) if (how === "replaces") question(to, change);
        continue;
      }
    }
    if (decision.lasts === "leaning" || withdrawn?.has(decision.id)) continue;
    if (questions && decision.lasts === "standing") {
      triggers.add(decision.id);
      for (const { rule, to, checked } of questions)
        if (all.get(rule)?.state === "holds" && checked.length && agreed(checked) !== "no")
          question(to, newer);
    }
    const isOnce = decision.lasts === "once";
    const counted = decision.does.filter(({ checked }) => agreed(checked) !== "no");
    /** To say again what was given up for something else, or never held, is to choose it anew. */
    const isRepeat = ({ to, how }: Decision["does"][number]) => {
      const line = lineFrom(all, to);
      const isGivenUp = line.slice(0, -1).some((one) => one.how === "replaces");
      const { lasts } = line.at(-1)?.decision ?? decision;
      return how === "again" && !isGivenUp && (isOnce || lasts === "standing" || lasts === "until");
    };
    // One that takes a place is listed there, so it is never only a repeat of another.
    const takes = !isOnce && counted.some((one) => one.how !== "ends" && !isRepeat(one));
    for (const does of counted) {
      const line = lineFrom(all, does.to);
      const older = line.at(-1);
      if (!older || older === newer || older.decision.saidAt > decision.saidAt) continue;
      // A repeat cannot transfer authority between threads or silently broaden a grant.
      if (does.how === "again" && decision.permission) {
        if (!older.decision.permission || isOnce) continue;
        if (
          older.message.session !== newer.message.session &&
          (!decision.permission.all || decision.permission.sensitive)
        )
          continue;
      }
      if (does.how === "again" && !takes) {
        if (!!decision.permission !== !!older.decision.permission) continue;
        if (
          decision.permission &&
          (decision.permission.all !== older.decision.permission?.all ||
            decision.permission.sensitive !== older.decision.permission?.sensitive)
        ) {
          Object.assign(older, {
            state: "replaced",
            replacedAt: decision.saidAt,
            by: decision,
            how: "replaces",
          });
          continue;
        }
        if (!isRepeat(does)) continue;
        (older.repeats ??= []).push(decision.message);
        dueFrom.delete(older.decision.id);
        if (decision.lasts === "until" && decision.untilAt) {
          const { lasts, until, untilAt } = decision;
          older.decision = { ...older.decision, lasts, until, untilAt };
        }
        Object.assign(older, {
          ...{
            confirmedAt: decision.saidAt,
            since: decision.saidAt,
            state: lasting(older),
            by: undefined,
            how: undefined,
          },
        });
        if (!isOnce) Object.assign(newer, { state: "again", by: older.decision, how: "again" });
        continue;
      }
      const how = does.how === "again" ? "replaces" : does.how;
      const over = line.filter((one) => one === older || one.state === "replaced");
      // An order for one occasion is no more than an exception to what is to be from now on.
      if (isOnce && how !== "ends" && over.some((one) => one.decision.lasts === "standing"))
        continue;
      if (agreed(does.checked) === "unclear") {
        if (older.state === "holds") {
          (newer.affected ??= []).push(older.decision, ...older.before);
          Object.assign(older, { state: "unsure", by: decision, how });
        }
      } else if (older.state !== "once") {
        const takesOver = how !== "ends" && !isOnce;
        for (const one of over)
          Object.assign(one, {
            state: takesOver ? "replaced" : "ended",
            ...(takesOver && { replacedAt: decision.saidAt }),
            by: decision,
            how,
          });
        if (takesOver) newer.before.unshift(older.decision, ...older.before);
        else (newer.affected ??= []).push(older.decision, ...older.before);
      }
    }
  }

  // A checked taking-back undoes the change's effects too. Replay once so later
  // choices still take their proper place, including a later use of a single rule.
  if (!withdrawn) {
    const ended = [...triggers].filter((id) => all.get(id)?.state === "ended");
    if (ended.length) return bySaying(every, until, new Set(ended));
  }

  const days = new Map(
    of(items, "events")
      .filter(({ saidAt }) => until === undefined || saidAt <= until)
      .map((one) => [one.id, one]),
  );
  const again = [...days.values()].flatMap((day) =>
    day.events.flatMap((event) => (event.became === "reopened" ? [{ day, event }] : [])),
  );
  /** When and how a closed issue was opened again, as far as a day that was asked for has it. */
  const openedAgain = (of: DayOnGitHub, { what, which, at }: Event) =>
    what === "issue"
      ? again.find(
          ({ day, event }) =>
            repositoryOf(day.id) === repositoryOf(of.id) && event.which === which && event.at > at,
        )
      : undefined;
  const answers = answersOn(items);
  const evidence = of(items, "evidence")
    .filter(({ id, until }) => !gone.has(id) && (messages.has(until) || days.has(until)))
    .flatMap(({ until, shows, saidAt }) => {
      const readTo = messages.get(until)?.saidAt ?? "";
      return shows.flatMap((show): Shown[] => {
        // What does not tell takes nothing back of what did.
        if (show.became === "unclear") return [];
        const day = show.event && days.get(show.event.of);
        if (day && !countedWhenRead(answers.get(repositoryOf(day.id)), saidAt)) return [];
        const event = day?.events[show.event?.n ?? 0];
        if (day && event) {
          const back = openedAgain(day, event);
          const { at } = back?.event ?? event;
          const words = wordsOf(day, back?.event ?? event);
          const entry = { at, whose: "github" as const, words, link: linkOf(day, event) };
          return [{ ...show, at, entry, ...(back && { became: "open", checked: [] }) }];
        }
        const { whose, message } = show.shownBy ?? {};
        const said = message && messages.get(message);
        if (!said || !whose) return [{ ...show, at: readTo }];
        const entry = entriesOf([said]).find((one) => one.whose === whose);
        const [at, words] = [entry?.at ?? said.saidAt, entry?.words ?? ""];
        return [{ ...show, at, entry: { at, whose, words } }];
      });
    })
    .sort(byTime);
  for (const shown of evidence) {
    const standing = all.get(shown.decision);
    if (!standing || standing.state === "happened") continue;
    const answer = shown.became === "happened" ? agreed(shown.checked) : "yes";
    const canSettle =
      shown.became === "happened" &&
      standing.decision.lasts === "until" &&
      (standing.state === "holds" || standing.state === "unsure");
    // The person's word at that time or later was said knowing it.
    if (shown.at <= standing.since) {
      // With a tap they say that what was due is still to be done, unless it had been done by then.
      const from = dueFrom.get(shown.decision);
      if (!canSettle || from === undefined || shown.at <= from) continue;
      if (answer === "due") Object.assign(standing, { due: standing.due ?? shown, shown });
      if (answer === "yes") {
        Object.assign(standing, { due: undefined, shown: undefined });
        dueFrom.delete(shown.decision);
      }
      continue;
    }
    if (answer === "no") continue;
    // One that is due leaves the list only by what shows that it is done.
    if (standing.due && shown.became === "happened" && answer !== "yes") continue;
    standing.shown = shown;
    if (!canSettle) continue;
    if (answer !== "due") standing.state = answer === "yes" ? "happened" : "unsure";
    else {
      Object.assign(standing, { due: shown, since: shown.at });
      if (!standing.by) standing.state = "holds";
    }
  }

  return all;
}

/** A renewal at or after the limit, or work now due, outlives the old deadline. */
export function deadlineOf({ decision, confirmedAt, due }: Standing) {
  const { untilAt } = decision;
  return !due && untilAt && confirmedAt < untilAt ? untilAt : undefined;
}

/** The next change without another word, shared by live views and holding.db. */
function clockChange(standing: Standing) {
  const { state, decision, since, shown } = standing;
  if (decision.lasts !== "until" || (state !== "holds" && state !== "unsure")) return;
  const untilAt = deadlineOf(standing);
  if (untilAt) return { at: untilAt, state: "happened" } as const;
  if (state !== "holds") return;
  const last = shown?.became === "open" && shown.at > since ? shown.at : since;
  const at = new Date(Date.parse(last) + GOOD_FOR_DAYS * DAY + 1).toISOString();
  return { at, state: "stale" } as const;
}

/** What the clock does to them, in place. */
function byTheClock(all: Map<string, Standing>, now: string): Map<string, Standing> {
  for (const standing of all.values()) {
    const { decision, due } = standing;
    const change = clockChange(standing);
    if (change && change.at <= now) {
      standing.state = change.state;
      if (change.state === "happened") {
        // The clock itself shows when it ended, without a thread entry.
        standing.shown = { decision: decision.id, became: "happened", at: change.at, checked: [] };
        delete standing.by;
        delete standing.how;
      }
    }
    standing.askFirst =
      !due &&
      (decision.holdsBack || standing.askFirst) &&
      (standing.state === "stale" || standing.state === "unsure");
  }
  // What was to be from now on holds again when what took its place for a time is over.
  for (const standing of all.values()) {
    if (standing.state !== "replaced" || standing.decision.lasts !== "standing") continue;
    const { correction, confirmedAt } = standing;
    if (correction?.says === "outdated" && correction.saidAt > confirmedAt) continue;
    let next: Standing | undefined = standing;
    do next = next.by && all.get(next.by.id);
    while (next?.state === "replaced" && next.decision.lasts === "until");
    if (next?.decision.lasts === "until" && !isListed(next))
      Object.assign(standing, { state: "holds", by: undefined, how: undefined });
  }
  return all;
}

type Event = DayOnGitHub["events"][number];
/** The part of a day's id before its date is the same for all days of a repository, also when it is renamed. */
export const repositoryOf = (day: string) => day.slice(0, -"-2031-04-01".length);
/** What happened on GitHub, in one line. */
const wordsOf = ({ project }: DayOnGitHub, { what, which, title, became, into }: Event) =>
  `${what} ${which} in ${project}, ${became}${into && !into.isDefault ? ` into the side branch ${into.branch}` : ""}: ${title}`;
const PATHS = { issue: "issues", "pull request": "pull", release: "releases/tag" };
const linkOf = ({ address }: DayOnGitHub, { what, which }: Event) =>
  `https://github.com/${address}/${PATHS[what]}/${which.replace(/^#/, "")}`;

/** How a decision stands before anything is done to it. */
const lasting = ({ decision: { lasts }, state }: Standing): Standing["state"] =>
  lasts === "once" || lasts === "leaning" ? lasts : state === "again" ? state : "holds";

/** Whether a decision is about one of these projects, as far as is known. Without any, it is. */
export const isAbout = (applies: Decision["applies"], project: string | undefined) =>
  project === undefined || !Array.isArray(applies) || applies.includes(project);

const of = <K extends Kind>(items: readonly Item[], kind: K) =>
  items.filter((item): item is Extract<Item, { kind: K }> => item.kind === kind);

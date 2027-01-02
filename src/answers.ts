/** What the tools answer: the record's decisions shaped for an agent, as data and as text. */
import { audience, type Audience, forSession } from "./permissions.ts";
import { RefusedArgument } from "./failure.ts";
import type { CHANGES } from "./answer-text.ts";
import { findIds, shortIds } from "./ids.ts";
import { isDecision } from "./owner.ts";
import { corrected } from "./corrections.ts";
import type { Answers, Correction, Decision, Item } from "./items.ts";
import { readingsOf, scriptMessages } from "./readings.ts";
import { inOrder } from "./order.ts";
import {
  deadlineOf,
  isAbout,
  isListed,
  lineFrom,
  type Standing,
  standings,
  standingsOnward,
} from "./view.ts";

interface Words {
  id: string;
  saidAt: string;
  /** The person's exact words. */
  words: string;
}

export interface Quote extends Words {
  /** The decision as one sentence that stands alone. */
  sentence: string;
  /** The projects it is about, everywhere, or unknown. */
  appliesTo: Decision["applies"];
}

/** What a later decision does to an earlier one, so that it reads as a sentence. */
const DOES = {
  again: "says again",
  narrows: "narrows",
  replaces: "replaces",
  ends: "ends",
} as const satisfies Record<Decision["does"][number]["how"], string>;

export interface ShownEntry {
  became: string;
  saidAt: string;
  whose: "person" | "session" | "github";
  /** What is on GitHub ends with its link. */
  words: string;
  checked: Answers;
}

export interface DecisionEntry extends Quote {
  type: "decision";
  permission?: NonNullable<Decision["permission"]> & { session: string };
  elsewhere?: true;
  verbatim?: true;
  previous?: string[];
  lasts: Decision["lasts"];
  /** The event that ends it. */
  until?: string | undefined;
  untilAt?: string;
  /** What nothing names, so that the sentence leaves it open. */
  missing?: string | undefined;
  /** What the session had proposed, in its own words, when the person agreed to that. */
  accepted?: string | undefined;
  /** Their last word that it holds, if they said it again. Nothing a session does counts. */
  lastConfirmed: string;
  state: Standing["state"] | "withdrawn";
  /** It may hold something back, and is stale or unsure: the person has to say. */
  askFirst: boolean;
  /** What was chosen has been carried out. */
  inPlace: boolean;
  /** What shows that its event has happened, when what it says to do then is still to be done. */
  due?: ShownEntry | undefined;
  /** The later decision that repeats, replaces or ends it, or that may. */
  by?: Quote | undefined;
  /** The end of the chain beyond by. A correction ends it without another decision. */
  endedBy?: Quote | null;
  /** For one that is over, what holds in its place. */
  now?: Quote | undefined;
  /** What it took the place of, newest first. */
  before: Quote[];
  /** What followed and shows how it stands: in its session, or on GitHub, with a link. */
  shown?: ShownEntry | undefined;
  /** What it does to earlier decisions, and what others answered to that. */
  does: { id: string; how: (typeof DOES)[keyof typeof DOES]; checked: Answers }[];
  withdrawnBecause?: string | undefined;
  /** What the person said of this entry itself, with one tap. */
  correction?: Pick<Correction, "id" | "says" | "saidAt" | "from"> | undefined;
}

export interface BriefLine {
  type: "brief";
  text: string;
  /** Whose words `text` is. */
  wordsOf: "a decision" | "a brief";
  /** The ids of the decisions it stands in for. */
  decisions: string[];
  lastConfirmed: string;
  appliesTo: Quote["appliesTo"];
}
export type BriefEntry = DecisionEntry | BriefLine;

type HistoryEntry =
  | (DecisionEntry & { place: "asked" | "beside" })
  /** `file` is the name its links to other records expect it to have. */
  | { type: "aidr"; file: string; markdown: string };

/** `change` is what differs in what holds; `CHANGES` says each in words. */
interface ChangeEntry extends DecisionEntry {
  change: keyof typeof CHANGES;
}

interface MessageEntry extends Words {
  type: "message";
  /** The project it was typed in. */
  typedIn?: string | undefined;
  answering?: string | undefined;
  /** Set when `words` is shortened. */
  wholeMessageAt?: string | undefined;
  decisions: DecisionEntry[];
}
/** A session's own words, not the person's; it decides nothing. */
interface NoteEntry {
  type: "note";
  id: string;
  savedAt: string;
  session: string;
  basis: "inferred" | "relayed";
  agent?: string | undefined;
  model?: string | undefined;
  project?: string | undefined;
  note: string;
}
type FoundEntry = DecisionEntry | MessageEntry | NoteEntry;

export type Entry = BriefEntry | HistoryEntry | ChangeEntry | FoundEntry;

const quote = ({ id, saidAt, words, text, applies }: Decision): Quote => ({
  ...{ id, saidAt, words, sentence: text, appliesTo: applies },
});

const shownEntry = ({ became, checked, entry }: NonNullable<Standing["shown"]>) =>
  entry && {
    ...{ became, saidAt: entry.at, whose: entry.whose, checked },
    words: entry.link ? `${entry.words}\n${entry.link}` : entry.words,
  };

function entryOf(all: ReadonlyMap<string, Standing>, standing: Standing): DecisionEntry {
  const { decision, state, askFirst, confirmedAt, by, before, due, shown, correction } = standing;
  const { lasts, until, missing, accepted, does } = decision;
  const untilAt = deadlineOf(standing);
  const last = state === "holds" ? undefined : lineFrom(all, decision.id).at(-1);
  return {
    type: "decision",
    ...quote(decision),
    ...(decision.permission && {
      permission: { ...decision.permission, session: standing.message.session },
    }),
    ...(standing.wording || decision.message === decision.id ? { verbatim: true } : {}),
    ...{ lasts, until, missing, accepted, state, askFirst, lastConfirmed: confirmedAt },
    ...(untilAt && { untilAt }),
    inPlace: shown?.became === "in place",
    ...(due && { due: shownEntry(due) }),
    ...(by && { by: quote(by) }),
    ...(last?.state === "ended" &&
      last !== standing && { endedBy: last.by ? quote(last.by) : null }),
    ...(last?.state === "holds" && { now: quote(last.decision) }),
    before: before.map(quote),
    ...(shown?.entry && { shown: shownEntry(shown) }),
    does: does.map(({ to, how, checked }) => ({ id: to, how: DOES[how], checked })),
    ...(correction && {
      correction: {
        ...{ id: correction.id, says: correction.says },
        ...{ saidAt: correction.saidAt, from: correction.from },
      },
    }),
  };
}

/** The decisions that count, as they stand, and which of them are about the project. */
export function view(
  items: readonly Item[],
  project?: string,
  at?: string,
  now?: string,
  line?: Audience,
) {
  const all = standings(items, { at, ...(now !== undefined && { now }) });
  const entries = new Map<string, DecisionEntry>();
  for (const [id, one] of all) {
    const entry = entryOf(all, one);
    if (line) {
      // A bare cross-reference lacks the scope and warning of a full permission entry.
      for (const key of ["by", "now", "endedBy"] as const) {
        const other = entry[key];
        if (other && all.get(other.id)?.decision.permission) delete entry[key];
      }
      entry.before = entry.before.filter((other) => !all.get(other.id)?.decision.permission);
    }
    const visible = line ? forSession(entry, line) : entry;
    if (visible) entries.set(id, visible);
  }
  const here = (id: string) => {
    const decision = all.get(id)?.decision;
    return decision !== undefined && isAbout(decision.applies, project);
  };
  return { all, entries, here };
}

interface Listed {
  entry: DecisionEntry;
  message: string;
  /** What it comes from, by id: itself, those it took the place of or that said it again, what shows it. */
  covers: string[];
  repeats: string[];
  affected: string[];
  from: string;
  /** From when the clock alone changes it, or takes it off the list. */
  to?: string;
}

/**
 * What is listed as of `now` and will be later when nothing more is said, and the messages that
 * changed what held.
 */
export function listedOnward(items: readonly Item[], now: string) {
  const listed: Listed[] = [];
  const open = new Map<string, { how: string; row: Listed }>();
  let changed: string[] | undefined;
  for (const { from, all } of standingsOnward(items, now)) {
    changed ??= [...all.values()].flatMap(({ decision: { does, message } }) =>
      does.some(({ how }) => how !== "again") ? [message] : [],
    );
    /** Of each decision, the one that stands for it now. */
    const nowBy = Map.groupBy(all.keys(), (id) => lineFrom(all, id).at(-1)?.decision.id);
    for (const [id, one] of all) {
      const how = isListed(one) ? `${one.state} ${one.askFirst}` : undefined;
      const was = open.get(id);
      if (was?.how === how) continue;
      if (was) was.row.to = from;
      open.delete(id);
      if (!how) continue;
      const { due, correction } = one;
      const shows = [one.wording?.id, correction?.id, due?.shownBy?.message, due?.event?.of];
      const covers = [...(nowBy.get(id) ?? []), ...shows.filter((id) => id !== undefined)];
      const affected = [...one.before, ...(one.affected ?? [])].flatMap(({ id, message }) => [
        id,
        message,
        ...(all.get(id)?.repeats ?? []),
      ]);
      const row = {
        entry: entryOf(all, one),
        message: one.decision.message,
        covers,
        from,
        repeats: one.repeats ?? [],
        affected,
      };
      listed.push(row);
      open.set(id, { how, row });
    }
  }
  return { listed, changed: changed ?? [] };
}

/** What a list leaves out for being about other projects, and what it shows with no known one. */
function sorted<T extends DecisionEntry>(entries: T[], here: (id: string) => boolean) {
  const shown = entries.filter(({ id }) => here(id));
  const others = entries.filter(({ id }) => !here(id));
  const projects = new Set(others.flatMap((e) => (Array.isArray(e.appliesTo) ? e.appliesTo : [])));
  return {
    entries: shown,
    unknownScope: shown.filter(({ appliesTo }) => appliesTo === "unknown").length,
    otherProjects: { count: others.length, projects: [...projects].sort() },
  };
}

const LISTS = {
  holding: isListed,
  leaning: ({ state }: Standing) => state === "leaning",
  stale: (one: Standing) => one.state === "stale" && !isListed(one),
  unsure: (one: Standing) => one.state === "unsure" && !isListed(one),
  once: ({ state }: Standing) => state === "once",
};
export type List = keyof typeof LISTS;
/** How many are in each of the other lists. */
export type Counts = Record<Exclude<List, "holding">, number>;

/** What holds, or another of the lists. Always with the number in each of the others. */
export function heldEntries(
  items: readonly Item[],
  {
    project,
    at,
    now,
    show = "holding",
    session,
  }: {
    project?: string;
    at?: string;
    now?: string;
    show?: List;
    session?: string | undefined;
  } = {},
) {
  const { all, entries, here } = view(items, project, at, now, audience(items, session));
  const pick = (list: List) =>
    sorted(
      [...all.values()]
        .filter(LISTS[list])
        .flatMap(({ decision }) => entries.get(decision.id) ?? []),
      here,
    );
  const count = (list: List) => pick(list).entries.length;
  const counts: Counts = {
    ...{ leaning: count("leaning"), stale: count("stale") },
    ...{ unsure: count("unsure"), once: count("once") },
  };
  return { ...pick(show), counts };
}

function takenBack(items: readonly Item[], id: string): string | undefined {
  const why = items.find((item) => item.kind === "retraction" && item.item === id)?.text;
  if (why !== undefined) return why;
  if (readingsOf(items).nowOf(id) === undefined)
    return "A later reading of the message found no such decision.";
  const { was, isMoot } = corrected(items);
  if (was(id)?.says === "wrong") return "The person said that it is wrong: they never decided it.";
  if (items.some((item) => item.kind === "decision" && item.id === id && isMoot(item)))
    return "It was read in place of another one that the person called wrong, and no longer does.";
  return undefined;
}

/** The id of every decision in the record, which a short id is told apart from. */
export const decisionIds = (items: readonly Item[]) =>
  items.flatMap((item) => (isDecision(item) ? [item.id] : []));

/**
 * The whole id of the decision that `given` names, whole or short, or of the one that stands for it
 * since a second reading of its message. Throws when it names several.
 */
export function decisionId(items: readonly Item[], given: string): string {
  const days = new Map(
    items.flatMap((item) => (isDecision(item) ? [[item.id, item.saidAt.slice(0, 10)]] : [])),
  );
  const ids = [...days.keys()];
  const found = findIds(ids, given);
  const { nowOf } = readingsOf(items);
  const [first = given] = found;
  const now = nowOf(first);
  // A short id that was told before the second reading can begin the ids of both.
  if (found.length < 2 || (now && found.every((id) => nowOf(id) === now))) return now ?? first;
  const short = shortIds(ids);
  const reason = `is the beginning of ${found.length} ids, so it is not known which decision is meant. Call again with one of: ${found.map((id) => `${short(id)} (said ${days.get(id)})`).join(", ")}.`;
  throw new RefusedArgument(`"${given}" ${reason}`, `That prefix ${reason}`);
}

/** Why there is nothing to show for an id. */
export function absent(items: readonly Item[], id: string) {
  const why = takenBack(items, id);
  const advice = "Take ids from what_holds, what_changed or search_memory.";
  return new RefusedArgument(
    why === undefined
      ? `No decision that counts has the id "${id}". ${advice}`
      : `Decision "${id}" was withdrawn as recorded by mistake, so it never counted. The reason given: ${JSON.stringify(why)}`,
    why === undefined
      ? "No decision that counts has that id. " + advice
      : "That decision was withdrawn as recorded by mistake, so it never counted. " + advice,
  );
}

/** The decision with all that did something to it and all that it did something to, in turn. */
export function historyEntries(items: readonly Item[], given: string, line?: Audience) {
  const id = decisionId(items, given);
  const { all, entries } = view(items, undefined, undefined, undefined, line);
  if (!entries.has(id)) throw absent(items, id);
  const chain = new Set([id]);
  for (const one of chain)
    for (const { decision } of all.values()) {
      const touched = decision.does.map(({ to }) => to);
      if (decision.follows) touched.push(decision.follows.rule, decision.follows.change);
      for (const { rule, to } of decision.questions ?? []) touched.push(rule, to);
      if (decision.id === one) for (const to of touched) chain.add(to);
      else if (touched.includes(one)) chain.add(decision.id);
    }
  return [...chain]
    .flatMap((one) => entries.get(one) ?? [])
    .sort(inOrder)
    .map((entry) => ({
      ...entry,
      ...(!entry.elsewhere &&
        all.get(entry.id)?.wording && { previous: all.get(entry.id)?.wording?.previous }),
      place: entry.id === id ? ("asked" as const) : ("beside" as const),
    })) satisfies HistoryEntry[];
}

/** The record as it was or is at a time, by which it is known what is stale. */
interface Snapshot {
  items: readonly Item[];
  now: string;
}

/** What holds differently between two snapshots of the record, whatever made the difference. */
export function changeEntries(
  before: Snapshot,
  after: Snapshot,
  project?: string,
  session?: string,
) {
  const was = view(before.items, undefined, undefined, before.now, audience(before.items, session));
  const is = view(after.items, undefined, undefined, after.now, audience(after.items, session));
  const { nowOf } = readingsOf(after.items);
  const scripts = scriptMessages(after.items);
  const wasFor = new Map([...was.all].map(([id, one]) => [nowOf(id) ?? id, one]));
  const changed = (id: string): ChangeEntry[] => {
    const [old, one] = [wasFor.get(id), is.all.get(id)];
    if (old && scripts.has(old.decision.message)) return [];
    const then = old && was.entries.get(old.decision.id);
    const held = then && old && isListed(old);
    const holds = is.entries.has(id) && one && isListed(one);
    if (held && !holds && one && !is.entries.has(id))
      return [{ ...then, state: "ended", change: "ends" }];
    if (!held && !holds) return [];
    const now = is.entries.get(id) ?? {
      ...(then as DecisionEntry),
      ...{ state: "withdrawn" as const, withdrawnBecause: takenBack(after.items, id) ?? "" },
    };
    if (held && !holds) return [{ ...now, change: "ends" }];
    if (!held && holds) return [{ ...now, change: old ? "holds again" : "starts" }];
    if (holds && !old?.due !== !one?.due)
      return [{ ...now, change: one?.due ? "now due" : "no longer due" }];
    if (holds && (old?.wording || one?.wording) && old?.decision.text !== one?.decision.text)
      return [{ ...now, change: "reworded" }];
    if (!holds || old?.askFirst === one?.askFirst) return [];
    return [{ ...now, change: one?.askFirst ? "now ask first" : "no longer ask first" }];
  };
  const all = [...new Set([...wasFor.keys(), ...is.all.keys()])].flatMap(changed);
  const here = new Set(
    all.flatMap(({ id, appliesTo }) => (isAbout(appliesTo, project) ? [id] : [])),
  );
  return sorted(all.sort(inOrder), (id) => here.has(id));
}

/**
 * For one search: which items matter to the project, and the ones it finds as entries. Rank messages
 * even when all their decisions were for one occasion. Only the best hit gets that exception.
 */
export function finder(
  items: readonly Item[],
  project?: string,
  withOnce = false,
  session?: string,
) {
  const {
    all,
    entries: decisions,
    here,
  } = view(items, project, undefined, undefined, audience(items, session));
  const { nowOf, items: current } = readingsOf(items);
  const byId = new Map(items.map((item) => [item.id, item]));
  const readFrom = Map.groupBy(all.values(), ({ decision }) => decision.message);
  const grants = new Set(
    current.flatMap((item) =>
      (item.kind === "decision" && item.permission) ||
      (item.kind === "reading" && item.decisions.some((d) => d.permission))
        ? [item.message]
        : [],
    ),
  );
  const passed = new Map<string, string[]>();
  const once = new Set<string>();
  const onceMessages = new Set<string>();

  /** A message matters where it was typed and where anything read from it does. */
  const matters = (id: string) => {
    const item = byId.get(id);
    if (isDecision(item)) return here(id);
    if (item?.kind !== "message" && item?.kind !== "note") return true;
    if (project === undefined || item.project === project) return true;
    const read = readFrom.get(id);
    return read ? read.some(({ decision }) => here(decision.id)) : item.project === undefined;
  };
  const fromGrantMessage = (id: string) =>
    (readFrom.get(id) ?? []).flatMap(({ decision }) =>
      here(decision.id) ? (decisions.get(decision.id) ?? []) : [],
    );
  const keep = (id: string) => {
    if (grants.has(id)) {
      const visible = fromGrantMessage(id);
      if (!visible.length) return false;
      if (withOnce || visible.some((entry) => entry.lasts !== "once")) return true;
      onceMessages.add(id);
      return false;
    }
    if (all.has(id) && !decisions.has(id)) return false;
    if (nowOf(id) !== id) return false; // the one that stands for it is found by itself
    if (matters(id)) {
      const own = all.get(id);
      const read = own ? [own] : (readFrom.get(id) ?? []);
      if (withOnce || !read.length || !read.every(LISTS.once)) return true;
      if (own) once.add(id);
      else onceMessages.add(id);
      return false;
    }
    const item = byId.get(id);
    // A message is counted by what was read from it.
    if (isDecision(item)) passed.set(id, Array.isArray(item.applies) ? item.applies : []);
    else if ((item?.kind === "message" || item?.kind === "note") && !readFrom.has(id))
      passed.set(id, item.project === undefined ? [] : [item.project]);
    return false;
  };

  const foundAs = (id: string): FoundEntry[] => {
    const item = byId.get(id);
    if (nowOf(id) !== id) return [];
    const decision = decisions.get(id);
    if (decision) return [decision];
    if (item?.kind === "message" && grants.has(id))
      return fromGrantMessage(id).filter(
        (entry) => withOnce || onceMessages.has(id) || entry.lasts !== "once",
      );
    if (item?.kind === "message")
      return [
        {
          ...{ type: "message", id, saidAt: item.saidAt, words: item.text },
          ...{ typedIn: item.project, answering: item.answering, wholeMessageAt: item.pointer },
          decisions: (readFrom.get(id) ?? []).flatMap(
            (one) => decisions.get(one.decision.id) ?? [],
          ),
        },
      ];
    if (item?.kind === "note" && takenBack(items, id) === undefined) {
      const { kind: type, saidAt: savedAt, receivedAt: _, text: note, ...rest } = item;
      return [{ type, savedAt, note, ...rest }];
    }
    return [];
  };

  /**
   * The found items as the record has them now, in the order given. Withdrawn ones are left out, and
   * so is a message whose decisions are all found themselves.
   */
  const found = (ids: readonly string[]) => {
    const best = ids[0];
    const hits = new Set(ids);
    const told = (entry: FoundEntry) =>
      entry.type === "message" &&
      entry.decisions.length > 0 &&
      entry.decisions.every(({ id }) => hits.has(id));
    const entries = [
      ...new Map(
        ids
          .flatMap(foundAs)
          .filter((entry) => !told(entry))
          .map((entry) => [entry.id, entry]),
      ).values(),
    ];
    const included = new Set(
      entries.flatMap((entry) => {
        if (entry.type === "decision") return [entry.id];
        if (entry.type === "message" && entry.id === best)
          return entry.decisions.map(({ id }) => id);
        return [];
      }),
    );
    const unknown = (entry: FoundEntry) => {
      if (entry.type === "decision") return entry.appliesTo === "unknown";
      if (entry.type === "note") return entry.project === undefined;
      return !entry.typedIn && entry.decisions.every(({ appliesTo }) => appliesTo === "unknown");
    };
    return {
      entries,
      unknownScope: entries.filter(unknown).length,
      otherProjects: {
        count: passed.size,
        projects: [...new Set([...passed.values()].flat())].sort(),
      },
      counts: { once: once.difference(included).size },
    };
  };
  return { keep, onceMessages, found };
}

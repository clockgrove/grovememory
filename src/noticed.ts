/**
 * What the record and the logs show that the memory did. It is worked out by code, the same each
 * time, so a run that stopped loses none of it.
 */
import { justBefore } from "./order.ts";
import { stat } from "node:fs/promises";
import { shortIds } from "./ids.ts";
import { agreed } from "./doubt.ts";
import { type Answers, idsOf, type Item, type Kind, textsOf } from "./items.ts";
import { assistantRows, type LogFolders, scanLogs } from "./logs.ts";
import { isWhole } from "./readings.ts";
import { isDecision } from "./owner.ts";
import { PLACEHOLDER } from "./redact.ts";
import type { EventOf, NewEvent } from "./usage.ts";
import { isListed, type Standing, standings } from "./view.ts";

/** Kinds of which a decision needs only what is linked to it. All of any other kind counts for all. */
const LINKED: readonly Kind[] = [
  "addition",
  "copy",
  "decision",
  "evidence",
  "extract",
  "message",
  "note",
  "reading",
  "spending",
];

/** A decision with all that says how it stands, alone among the items, so that it is quick to ask often. */
export interface Family {
  items: Item[];
  /** When the memory learned something about it, in order. */
  learned: string[];
}

/** Gives the family of a decision by its id. */
export function familiesOf(items: readonly Item[]): (decision: string) => Family {
  const byId = new Map(items.map((item) => [item.id, item]));
  const namedBy = new Map<string, Item[]>();
  for (const item of items)
    if (item.kind === "decision" || item.kind === "evidence")
      for (const id of idsOf(item)) namedBy.set(id, [...(namedBy.get(id) ?? []), item]);
  const rest = items.filter(({ kind }) => !LINKED.includes(kind));
  /** The readings of what was looked at twice, by the message: they say which reading counts. */
  const readings = Map.groupBy(
    items.filter((item) => item.kind === "reading").filter((one) => one.first || isWhole(one)),
    ({ message }) => message,
  );

  const known = new Map<string, Family>();
  return (decision) => {
    const before = known.get(decision);
    if (before) return before;
    const linked = new Set(byId.has(decision) ? [byId.get(decision) as Item] : []);
    for (const item of linked) {
      const isChoice = isDecision(item);
      if (isChoice) {
        for (const one of namedBy.get(item.id) ?? []) linked.add(one);
        const both = item.kind === "decision" ? (readings.get(item.message) ?? []) : [];
        if (both.length > 1) for (const reading of both) linked.add(reading);
      }
      if (isChoice || item.kind === "evidence")
        for (const id of idsOf(item)) {
          const named = byId.get(id);
          // An evidence is about others too, which have nothing to do with this one.
          if (named && (isChoice || !isDecision(named))) linked.add(named);
        }
    }
    const ids = new Set([...linked].map(({ id }) => id));
    const about = rest.filter((item) => idsOf(item).some((id) => ids.has(id)));
    const times = [...linked, ...about].map(({ receivedAt }) => receivedAt);
    const family = {
      items: [...new Set([...linked, ...rest])],
      learned: [...new Set(times)].sort(),
    };
    for (const one of linked) if (isDecision(one)) known.set(one.id, family);
    return family;
  };
}

/** Whether it held once and does not any more. What is only stale or unsure is not known to be over. */
export const isOver = ({ state }: Standing) =>
  state === "replaced" || state === "ended" || state === "happened";

/**
 * How the decisions of a family stood at a time, by all that is known now. The record keeps what
 * happened on GitHub by the day, and here each event counts from its own time.
 */
export function stoodAt(family: readonly Item[], at: string): Map<string, Standing> {
  const known = family.map((item): Item => {
    if (item.kind !== "events" || item.saidAt <= at) return item;
    // An event keeps its place, by which it is named. One without a time shows nothing.
    const events = item.events.map((event) => (event.at <= at ? event : { ...event, at: "" }));
    return { ...item, saidAt: at, events };
  });
  return standings(known, { at });
}

/** Since when one that is over is, and what showed it: a decision's message, an entry's, or a tap. */
export function endOf({ by, shown, state, correction }: Standing): {
  at: string;
  message?: string;
} {
  if (state === "ended" && !by) return { at: correction?.saidAt ?? "" };
  if (state !== "happened") return { at: by?.saidAt ?? "", ...(by && { message: by.message }) };
  const message = shown?.shownBy?.message;
  return { at: shown?.at ?? "", ...(message && { message }) };
}

/** The end in force when a reminder was given, including the instant it ended. */
export function endWhenGiven(familyOf: ReturnType<typeof familiesOf>, id: string, at: string) {
  const standing = stoodAt(familyOf(id).items, at).get(id);
  return standing && isOver(standing) ? endOf(standing) : undefined;
}

/** Each time the person said a decision again while it was listed as holding. */
export function repeatsIn(items: readonly Item[], familyOf = familiesOf(items)) {
  const messages = new Map(items.map((item) => [item.id, item]));
  const found = new Map<
    string,
    { at: string; session: string; message: string; decision: string }
  >();
  for (const one of items) {
    if (one.kind !== "decision" || !one.does.some(({ how }) => how === "again")) continue;
    const said = messages.get(one.message);
    if (said?.kind !== "message") continue;
    const { items: family } = familyOf(one.id);
    const at = one.saidAt;
    const before = stoodAt(family, justBefore(at));
    for (const { decision, confirmedAt } of stoodAt(family, at).values()) {
      const was = before.get(decision.id);
      if (confirmedAt === at && was && isListed(was))
        found.set(`${said.id} ${decision.id}`, {
          ...{ at, session: said.session, message: said.id, decision: decision.id },
        });
    }
  }
  return [...found.values()];
}

/** Each time the memory learned that a decision was over. */
function endingsIn(items: readonly Item[], familyOf: (decision: string) => Family): NewEvent[] {
  const through = new Date().toISOString();
  const families = new Set(items.filter(isDecision).map(({ id }) => familyOf(id)));
  return [...families].flatMap(({ items: family, learned }) => {
    let before = new Map<string, Standing>();
    // Replay deadlines between receipts too, even if nothing else was ever written.
    const times = new Set(learned);
    for (const item of family)
      if (
        item.kind === "decision" &&
        item.untilAt &&
        item.receivedAt < item.untilAt &&
        item.untilAt <= through
      )
        times.add(item.untilAt);
    return [...times].sort().flatMap((at) => {
      const known = family.filter(({ receivedAt }) => receivedAt <= at);
      const now = standings(known, { now: at });
      const ended = [...now.values()].filter((one) => {
        const { id, was: first = [] } = one.decision;
        const was = [id, ...first].map((id) => before.get(id)).find((one) => one);
        const { lasts } = one.decision;
        // An issue that was opened again and closed ends what waits for it a second time.
        const isSame =
          was && isOver(was) && (one.state !== "happened" || endOf(was).at === endOf(one).at);
        return isOver(one) && !isSame && (lasts === "standing" || lasts === "until");
      });
      before = now;
      return ended.map((one): NewEvent => {
        const isGitHub = one.shown?.entry?.whose === "github";
        const byPerson = one.by ? "person" : "tap";
        const by = one.state !== "happened" ? byPerson : isGitHub ? "github" : "evidence";
        const endedAt = endOf(one).at;
        return { at, kind: "decision_ended", decision: one.decision.id, endedAt, by };
      });
    });
  });
}

function redactedIn(item: Item): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const placeholder of textsOf(item).join("\n").match(new RegExp(PLACEHOLDER, "g")) ?? []) {
    const type = placeholder.slice(1, placeholder.indexOf(":"));
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

const judged = (
  { receivedAt: at }: Item,
  question: EventOf<"judged">["question"],
  decision: string,
  checked: Answers,
  to?: string,
): NewEvent[] =>
  checked.length
    ? [
        {
          ...{ at, kind: "judged", question, decision, ...(to && { to }) },
          wording: checked[0]?.judge.version.match(/(?:^| )([a-z]*\d+)$/)?.[1] ?? "0",
          answers: checked.map(({ judge: { family, name }, answer }) => ({
            ...{ model: family === name ? name : `${family}/${name}`, answer },
          })),
          result: agreed(checked),
        },
      ]
    : [];

/** What the record's items say was done: taken in, judged, corrected, ended and said again. */
export function eventsOf(items: readonly Item[]): NewEvent[] {
  const familyOf = familiesOf(items);
  return [
    ...items.flatMap((item): NewEvent[] => {
      const { id, receivedAt: at } = item;
      if (item.kind === "message") {
        const { session, saidAt } = item;
        return [{ at, kind: "message_in", id, session, saidAt, redacted: redactedIn(item) }];
      }
      if (item.kind === "decision")
        return item.does.flatMap(({ to, how, checked }) => judged(item, how, id, checked, to));
      if (item.kind === "correction") {
        const { saidAt, of: decision, says } = item;
        return [{ at: saidAt, kind: "correction", id, decision, says }];
      }
      if (item.kind === "evidence")
        return item.shows.flatMap(({ decision, checked }) =>
          judged(item, "happened", decision, checked),
        );
      return [];
    }),
    ...endingsIn(items, familyOf),
    ...repeatsIn(items, familyOf).map((one): NewEvent => ({ kind: "repeated", ...one })),
  ];
}

/** The ids in a text, whole or as the tools shorten them. A `-` or `_` at the end is no part of one. */
const ids = (text: string) =>
  [...text.matchAll(/(?<![\w-])[a-z0-9][a-z0-9_-]*(?:\.\.[a-z0-9_-]+)?/g)].map(([id]) => bare(id));
const bare = (id: string) => id.replace(/[-_]+$/, "");

/**
 * How the hook names a message: short, and as its decisions' ids begin. Of a dialog, the answers to
 * its questions differ only at the end.
 */
export const nameOf = (message: string) =>
  message.replace(/^(claude-[0-9a-f]{8})-[0-9a-f-]{27}(?:-(\d+))?$/, (_, begin, n) =>
    n ? `${begin}..${n}` : begin,
  );

/**
 * Where a session named, in its own words, what it had been given before: a decision, or a message
 * that the hook told. A tool's answer is found by the id its call has in the log too. What the hook
 * gave has none, so what the session wrote after that time counts.
 *
 * Only logs that changed at `since` or later are opened, and none that was last written before the first
 * answer. One that is opened is read from its start, as an answer can stand long before the words.
 */
export async function citedIn(
  folders: LogFolders,
  events: readonly EventOf<"served" | "told">[],
  items: readonly Item[],
  since = "",
): Promise<NewEvent[]> {
  return (await scanCitations(folders, events, items, since)).cited;
}

/** Only a complete scan can set the starting time for the next one. */
export async function scanCitations(
  folders: LogFolders,
  events: readonly EventOf<"served" | "told">[],
  items: readonly Item[],
  since = "",
) {
  const calls = new Map(
    events.flatMap((one) => (one.kind === "served" && one.call ? [[one.call, one]] : [])),
  );
  const told = Map.groupBy(
    events.filter((one) => one.kind === "told"),
    ({ session }) => session,
  );
  const cited: NewEvent[] = [];
  if (!calls.size && !told.size) return { cited, complete: false };
  const all = [...calls.values(), ...[...told.values()].flat()];
  const first = all.map(({ at }) => at).sort()[0] ?? "";
  const decisions = items.filter(isDecision);
  /** What an answer called each decision, as the record was then. */
  const namesIn = (at: string, given: readonly string[]) => {
    const short = shortIds(
      decisions.filter(({ receivedAt }) => receivedAt <= at).map(({ id }) => id),
    );
    return given.flatMap((id) => [[id, id] as const, [bare(short(id)), id] as const]);
  };
  const { files, complete } = await scanLogs(folders);
  for (const path of files) {
    const { mtime, ctime } = await stat(path);
    // A log that was moved here keeps the time it was written, and gets a new one of its change.
    if (mtime.toISOString() < first || ctime.toISOString() < since) continue;
    /** By each name a decision was given under in this log, which it is and by which call. */
    const names = new Map<string, { decision?: string; message?: string; call?: string }>();
    const heard = new Set<EventOf<"told">>();
    for await (const { row, session, at } of assistantRows(path)) {
      for (const one of told.get(session) ?? []) {
        if (heard.has(one) || one.at > at.toISOString()) continue;
        heard.add(one);
        for (const [name, decision] of namesIn(one.at, one.decisions ?? []))
          names.set(name, { decision });
        for (const message of one.messages)
          for (const name of [message, nameOf(message)]) names.set(name, { message });
      }
      for (const block of row.message.content) {
        const one = block.type === "tool_use" && calls.get(block.id);
        if (one)
          for (const [name, decision] of namesIn(one.at, [...one.decisions, ...one.others]))
            names.set(name, { decision, call: block.id });
        if (block.type !== "text" || !names.size) continue;
        for (const name of ids(String(block.text))) {
          const given = names.get(name);
          if (given) cited.push({ at: at.toISOString(), kind: "cited", session, ...given });
        }
      }
    }
  }
  return { cited, complete };
}

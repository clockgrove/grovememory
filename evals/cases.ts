/**
 * The person's corrections as test cases. Each one that counts is a case: the message, what it
 * answered and what followed, what the memory had made of it and which models did, and the person's
 * word. All of it is read from the record each time, so nothing is kept twice.
 *
 * `GROVEMEMORY_DIR=<folder> node evals/cases.ts` prints the practice cases, and totals of the sealed ones.
 * `... node evals/cases.ts --measure` reads the record's messages again with the system as it is now, in
 * memory, and prints only how many cases it gets right. It asks the models, so it costs what
 * `src/dream.ts` costs for the whole record.
 *
 * A hash of the message's id puts a case in practice or among the sealed ones, so all cases of one
 * message are on one side. Whoever changes the system may look at the practice cases only, so nothing
 * that this module gives or prints says what is in a sealed one.
 */
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { wordings } from "../src/owner.ts";
import { corrected } from "../src/corrections.ts";
import { kindOf, SetupError } from "../src/failure.ts";
import {
  type Answers,
  type Correction,
  type Decision,
  type Evidence,
  type Item,
  type Message,
  SAYS,
} from "../src/items.ts";
import { readingsOf } from "../src/readings.ts";
import { listedAt, measureNow, rate, type Share } from "./measure.ts";
import { openRecord } from "../src/open.ts";
import type { MemoryRecord } from "../src/record.ts";
import { threadsOf } from "../src/threads.ts";
import { isListed, type Standing, standings } from "../src/view.ts";

export interface Case {
  /** The decision. */
  id: string;
  says: Correction["says"] | "reword";
  wording?: string;
  at: string;
  /** Whether it was drawn at random. Only such ones count toward a rate. */
  sampled: boolean;
  message: Pick<Message, "text" | "saidAt" | "project" | "title" | "answering">;
  /** What the session replied and the person's next words, as far as the record has them. */
  followed: { reply?: string | undefined; next?: string | undefined } | "in a sealed case";
  /** What the memory had made of it by then, without the person's word on it. */
  system: Pick<Decision, "text" | "words" | "accepted" | "lasts" | "until" | "applies"> &
    Pick<Standing, "state" | "askFirst"> & {
      /** Whether its event had happened, and what it says to do then was still to be done. */
      due: boolean;
      /** The models that wrote it, and those that judged how it stands. */
      by: string[];
    };
}

export type Totals = Record<Case["says"], number>;

/** A case with its message and whether what the memory had was right. It stays in this module. */
interface Whole {
  shown: Case;
  message: Message;
  next: Message | undefined;
  wasRight: boolean;
}

const isSealed = ({ id }: Message) => (createHash("sha256").update(id).digest()[0] ?? 0) % 2 === 1;

function wholeCases(items: readonly Item[]): Whole[] {
  const decisions = new Map(
    items.flatMap((one) => (one.kind === "decision" ? [[one.id, one]] : [])),
  );
  const corrections = new Map(
    items.flatMap((one) => (one.kind === "correction" ? [[one.id, one]] : [])),
  );
  const nextOf = new Map(
    threadsOf(items).flatMap(({ messages }) => messages.map((one, n) => [one.id, messages[n + 1]])),
  );
  /** The corrections without which the decision would not be there, as it was read again for them. */
  const neededFor = (id: string): string[] => {
    const after = decisions.get(id)?.after;
    const of = after && corrections.get(after)?.of;
    return of ? [after, ...neededFor(of)] : [];
  };
  const edits = [...wordings(items).values()].flatMap((versions) =>
    versions.slice(-1).map((one) => ({ ...one, says: "reword" as const, sampled: false })),
  );
  return [...corrected(items).counting, ...edits].flatMap((one) => {
    // Only decisions read from messages can be reproduced by a new reading.
    if (!decisions.has(one.of)) return [];
    const needed = neededFor(one.of);
    const then = items.filter(
      (item) =>
        item.receivedAt <= one.receivedAt &&
        item.kind !== "wording" &&
        (item.kind !== "correction" || needed.includes(item.id)),
    );
    // The tap can be on what the first reading of the message gave.
    const of = readingsOf(then).nowOf(corrections.get(one.id)?.of ?? one.of) ?? one.of;
    const standing = standings(then, { now: one.saidAt }).get(of);
    if (!standing) return [];
    const { message, decision, state, askFirst, due } = standing;
    const { text, words, accepted, lasts, until, applies } = decision;
    const { saidAt, project, title, answering } = message;
    const next = nextOf.get(message.id);
    const shown: Case = {
      ...{ id: decision.id, says: one.says, at: one.saidAt, sampled: one.sampled },
      ...(one.says === "reword" && { wording: one.text }),
      message: { text: message.text, saidAt, project, title, answering },
      followed: { reply: next?.answering, next: next?.text },
      system: {
        ...{ text, words, accepted, lasts, until, applies, state, askFirst },
        due: due !== undefined,
        by: modelsOf(then, standing),
      },
    };
    return [{ shown, message, next, wasRight: isRight(one.says, standing) }];
  });
}

/** Whether what the memory had is what the person said. */
function isRight(says: Case["says"], standing: Standing): boolean {
  if (says === "wrong" || says === "reword") return false;
  if (says === "only once") return standing.state === "once";
  return isListed(standing) === (says === "still true");
}

/** The models that wrote a decision or judged how it stands, with the wording each was asked in. */
function modelsOf(then: readonly Item[], { decision, by, due, shown }: Standing): string[] {
  const { items } = readingsOf(then);
  const judges = (checked: Answers) => checked.map(({ judge }) => judge.version);
  const readings = items.flatMap((one) =>
    one.kind === "reading" &&
    [decision, by].some((of) => of && of.message === one.message && of.after === one.after)
      ? [one.by]
      : [],
  );
  const showing = [shown, due].filter((one) => one !== undefined);
  const evidence = items.flatMap((one) =>
    one.kind === "evidence" && one.shows.some((show) => showing.some((by) => isSame(show, by)))
      ? [one.by]
      : [],
  );
  const claims = [
    ...decision.does,
    ...(by?.does.filter(({ to }) => to === decision.id) ?? []),
    ...showing,
  ];
  return [
    ...new Set([...readings, ...evidence, ...claims.flatMap(({ checked }) => judges(checked))]),
  ];
}
type Show = Evidence["shows"][number];
const isSame = (a: Show, b: Show) =>
  a.decision === b.decision &&
  (a.event ? a.event === b.event : a.became === b.became && a.shownBy === b.shownBy);

const totals = (cases: readonly Whole[]) =>
  Object.fromEntries(
    [...SAYS, "reword"].map((says) => [
      says,
      cases.filter(({ shown }) => shown.says === says).length,
    ]),
  ) as Totals;

export interface Cases {
  practice: Case[];
  sealed: Totals;
  /** Of the entries drawn at random, on both sides, how many were right by the person's last word. */
  sample: Share;
}

/** The practice cases, and of the sealed ones how many there are. */
export function casesOf(items: readonly Item[]): Cases {
  const all = wholeCases(items);
  const sealed = all.filter(({ message }) => isSealed(message));
  const closed = new Set(sealed.map(({ message }) => message.id));
  const drawn = [
    ...new Map(all.flatMap((one) => (one.shown.sampled ? [[one.shown.id, one]] : []))).values(),
  ];
  return {
    practice: all
      .filter(({ message }) => !isSealed(message))
      .map(({ shown, next }) =>
        next && closed.has(next.id) ? { ...shown, followed: "in a sealed case" } : shown,
      ),
    sealed: totals(sealed),
    sample: [drawn.filter(({ wasRight }) => wasRight).length, drawn.length],
  };
}

export interface Scores {
  practice: Share;
  sealed: Share;
  sample: Share;
  /** Cases that this cannot tell, as another decision of the same message is listed, or none is. */
  untold: number;
}

/**
 * How many cases another run of the system over the same messages, `run`, gets right. A run writes its
 * own decisions, so it goes by the message: whether something from it is listed at the time of the tap.
 */
export function scoreCases(items: readonly Item[], run: readonly Item[]): Scores {
  const scores: Scores = { practice: [0, 0], sealed: [0, 0], sample: [0, 0], untold: 0 };
  const count = (share: Share, isRight: boolean) => {
    share[0] += Number(isRight);
    share[1]++;
  };
  const drawn = new Map<string, boolean>();
  for (const { shown, message } of wholeCases(items)) {
    // Presence cannot tell whether a sentence says what the owner meant.
    if (shown.says === "reword") {
      scores.untold++;
      continue;
    }
    const isToBe = shown.says === "still true";
    if (listedAt(items, shown.at).has(message.id) !== isToBe) {
      scores.untold++;
      continue;
    }
    const isRight = listedAt(run, shown.at).has(message.id) === isToBe;
    count(isSealed(message) ? scores.sealed : scores.practice, isRight);
    if (shown.sampled) drawn.set(shown.id, isRight);
  }
  for (const isRight of drawn.values()) count(scores.sample, isRight);
  return scores;
}

async function main(record: MemoryRecord, isMeasured = false) {
  const items = await record.items({ requireComplete: true });
  if (!isMeasured) {
    const { sample, ...cases } = casesOf(items);
    console.log(JSON.stringify({ ...cases, sample: `${rate(sample)} right` }, null, 2));
    return;
  }
  const messages = items.flatMap((item) => {
    if (item.kind !== "message") return [];
    const { receivedAt: _, kind: __, ...message } = item;
    return [message];
  });
  const copies = items.filter((item) => item.kind === "copy");
  const { items: run, report } = await measureNow(messages, copies);
  const { practice, sealed, sample, untold } = scoreCases(items, run);
  console.log(JSON.stringify(report, null, 1));
  console.log(`Right: practice ${practice.join(" of ")}; sealed ${sealed.join(" of ")}`);
  console.log(`Right of those drawn at random: ${rate(sample)}. Cases it cannot tell: ${untold}`);
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { measure: { type: "boolean" } } });
  // An error's message or cause can quote what is in a sealed case. Its kind cannot.
  await main(openRecord(), values.measure).catch((error) => {
    const why = error instanceof SetupError ? error.message : kindOf(error);
    console.error(`It could not be done: ${why}`);
    process.exitCode = 1;
  });
}

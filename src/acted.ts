/** Read completed work in order. Only the local join knows what was given. */
import { blindness, type Reading } from "./blind.ts";
import { kindOf, Progress, stopsAll } from "./failure.ts";
import { firstDeliveries, firstInLine, givenTo } from "./given.ts";
import { digest } from "./hits.ts";
import { shortIds } from "./ids.ts";
import type { Decision, Item, ItemOf, Message } from "./items.ts";
import { replyEnd } from "./reply-end.ts";
import { readingsOf } from "./readings.ts";
import type { Models } from "./models.ts";
import { familiesOf, nameOf, stoodAt } from "./noticed.ts";
import { JUDGES } from "./past-judge.ts";
import type { Event, EventOf, NewEvent, Usage } from "./usage.ts";
import { linesOf } from "./threads.ts";
import { inOrder } from "./order.ts";

export { JUDGES };
type Vote = EventOf<"assessment">;
type Votes = Partial<Record<Vote["role"], Vote>>;
const WORDING = "s5";
// Before s5 an agreed pair has no third vote to identify the former panel.
const formerThird = "anthropic/claude-sonnet-5.6";
export function judgeVersion(votes: Votes = {}) {
  return JSON.stringify(
    (["one", "other", "third"] as const).map((role) => [
      votes[role]?.model ??
        (role === "third" && votes.one && votes.one.wording !== WORDING
          ? formerThird
          : JUDGES[role]),
      votes[role]?.wording ?? votes.one?.wording ?? WORDING,
    ]),
  );
}
function settled({ one, other, third, empty }: Votes) {
  if (empty)
    return {
      answer: empty.answer,
      validity: empty.validity,
      differed: false,
      empty: true,
      corrected: false,
    };
  if (!one || !other) return;
  const answer = one.answer === other.answer ? one.answer : third?.answer;
  const validity = one.validity === other.validity ? one.validity : third?.validity;
  const corrected = !!one.corrected === !!other.corrected ? !!one.corrected : third?.corrected;
  if (answer && validity && corrected !== undefined)
    return { answer, validity, corrected, differed: one.answer !== other.answer };
}

type Resolve = (id: string) => string | undefined;
function votesIn(events: readonly Event[], nowOf: Resolve) {
  // A reread can join several old decisions. Never assemble a verdict from
  // readers who answered questions about different original subjects.
  const original = new Map<string, Votes>();
  for (const event of events) {
    if (event.kind !== "assessment") continue;
    const key = event.extract + " " + event.subject;
    const row = original.get(key) ?? {};
    row[event.role] = event;
    original.set(key, row);
  }
  const current = new Map<string, { subject: string; votes: Votes }>();
  for (const votes of original.values()) {
    const vote = votes.empty ?? votes.one ?? votes.other ?? votes.third!;
    const subject = nowOf(vote.subject);
    if (!subject) continue;
    const key = vote.extract + " " + subject;
    const result = settled(votes);
    // Only votes on the current wording can be resumed under the current id.
    if (!result && vote.subject !== subject) continue;
    const previous = current.get(key);
    const prior = previous && settled(previous.votes);
    if (
      prior &&
      (prior.corrected ||
        prior.answer !== "unrelated" ||
        !result ||
        (!result.corrected && result.answer === "unrelated"))
    )
      continue;
    current.set(key, { subject, votes });
  }
  return current;
}

// A vote is dated at the start of the extract. Only a copy that shares
// the entire stretch of work inherits its judgment.
function moments(items: readonly Item[], lineOf = linesOf(items)) {
  const ends = new Map(
    items.filter((item) => item.kind === "extract").map((item) => [item.id, item.until]),
  );
  const index = firstInLine(lineOf);
  return {
    has: index.has,
    take(session: string, subject: string, extract: string) {
      // Without the extract, only the session itself can claim the vote.
      index.include(session, subject, ends.get(extract) ?? "~");
    },
  };
}

export function assessments(
  events: readonly Event[],
  nowOf: Resolve = (id) => id,
  items: readonly Item[] = [],
) {
  const readings = [...votesIn(events, nowOf).values()].flatMap(({ subject, votes }) => {
    const result = settled(votes);
    if (!result) return [];
    const { at, session, extract } = votes.empty ?? votes.one!;
    return [{ at, session, subject, extract, version: judgeVersion(votes), ...result }];
  });
  readings.sort((a, b) =>
    inOrder({ saidAt: a.at, id: a.extract }, { saidAt: b.at, id: b.extract }),
  );
  const taken = moments(items);
  return readings.filter(({ session, subject, answer, corrected, extract }) => {
    if (taken.has(session, subject)) return false;
    if (corrected || answer !== "unrelated") taken.take(session, subject, extract);
    return true;
  });
}

interface Subject {
  of: Decision | Message;
  evidence: string[];
  votes: Votes;
}
interface JudgingBatch {
  extract: ItemOf<"extract">;
  asked: Subject[];
  requests: string[];
  following: string;
}

function* pendingBatches(
  every: readonly Item[],
  events: readonly Event[],
  now = new Date().toISOString(),
): Generator<JudgingBatch> {
  const { items, nowOf } = readingsOf(every);
  const { all, message, isSaidIn, decisionsIn, lineOf } = givenTo(every, events);
  const family = familiesOf(every);
  const votes = votesIn(events, nowOf);
  const taken = moments(items, lineOf);
  for (const { subject, votes: row } of votes.values()) {
    const result = settled(row);
    if (result && (result.corrected || result.answer !== "unrelated")) {
      const { session, extract } = row.empty ?? row.one!;
      taken.take(session, subject, extract);
    }
  }
  const { include, visible } = firstInLine(lineOf);
  for (const given of all) {
    const { session, at } = given;
    if (!session) continue;
    for (const { id } of decisionsIn(given)) include(session, id, at);
    for (const id of given.messages) include(session, id, at);
  }
  for (const event of events)
    if (event.kind === "told")
      for (const draw of event.draws ?? []) {
        const id = nowOf(draw.decision);
        if (id) include(event.session, id, event.at);
      }

  const byId = new Map(items.map((item) => [item.id, item]));
  const requests = Map.groupBy(
    items.filter((item) => item.kind === "message").sort(inOrder),
    (m) => m.session,
  );

  for (const extract of items.filter((item) => item.kind === "extract").sort(inOrder)) {
    const { session, saidAt, until } = extract;
    if (until.slice(0, 10) >= now.slice(0, 10)) continue;
    const asked: Subject[] = [];
    for (const [id, { at }] of visible(session)) {
      if (at >= saidAt || taken.has(session, id)) continue;
      const row = votes.get(extract.id + " " + id)?.votes ?? {};
      if (settled(row)) continue;
      const item = byId.get(id);
      if (item?.kind === "message") {
        if (isSaidIn(session, id)) continue;
        asked.push({
          of: item,
          evidence: item.answering ? [replyEnd(item.answering)] : [],
          votes: row,
        });
      } else if (item?.kind === "decision") {
        const related = family(id).items;
        const of = stoodAt(related, at).get(id)?.decision ?? item;
        const evidence = [
          message(of.message)?.text,
          ...related
            .filter(
              (one) =>
                one.kind === "decision" &&
                one.id !== id &&
                one.saidAt <= at &&
                one.saidAt >= of.saidAt,
            )
            .sort(inOrder)
            .map((one) => one.text),
        ];
        asked.push({ of, evidence: evidence.filter((s): s is string => !!s), votes: row });
      }
    }
    if (!asked.length) continue;
    const own = [...lineOf(session, until)]
      .flatMap(([id, through]) => (requests.get(id) ?? []).filter((m) => m.saidAt <= through))
      .sort(inOrder);
    const following = own.filter((m) => m.saidAt > saidAt);
    const next = requests.get(session)?.find((m) => m.saidAt > until);
    if (next) following.push(next);
    yield {
      following: following.map((m) => m.text).join("\n"),
      extract,
      asked,
      requests: own.map((m) => m.text),
    };
    // Unresolved votes (including a failed call) must not lose first place.
    for (const { of, votes } of asked) {
      const result = settled(votes);
      if (result?.answer !== "unrelated" || result.corrected)
        taken.take(session, of.id, extract.id);
    }
  }
}

/** The first outstanding look per pair, before any answers open up later extracts. */
export function dueBatches(...args: Parameters<typeof pendingBatches>) {
  return [...pendingBatches(...args)];
}

export function blindReader(items: readonly Item[], events: readonly Event[]) {
  const short = shortIds(items.filter((i) => i.kind === "decision").map((i) => i.id));
  return blindness([
    ...items.flatMap((i) => [
      i.id,
      nameOf(i.id),
      ...(i.kind === "decision" ? [short(i.id)] : []),
      ...("session" in i && i.session ? [i.session] : []),
    ]),
    ...events.flatMap((e) => ("call" in e && e.call ? [e.call] : [])),
  ]);
}

/** Merge overlapping citations from both independent readers in work order. */
function citedWork(work: string, spans: [number, number][]) {
  let end = 0;
  const pieces: string[] = [];
  for (const [start, until] of spans.sort(([a], [b]) => a - b)) {
    if (until <= end || until > work.length || start >= until) continue;
    if (start > end && pieces.length) pieces.push("\n…\n");
    pieces.push(work.slice(Math.max(start, end), until));
    end = until;
  }
  return pieces.join("");
}

export async function judgeSessions(
  usage: Usage,
  items: readonly Item[],
  models: Models,
  {
    judges = JUDGES,
    mayJudge,
    progress = new Progress(),
    now,
  }: {
    judges?: typeof JUDGES;
    mayJudge?: (() => boolean) | undefined;
    progress?: Progress;
    now?: string | undefined;
  } = {},
) {
  const { events } = await usage.events();
  const delivered = firstDeliveries(givenTo(items, events), true);
  let blind: ReturnType<typeof blindness> | undefined;
  for (const { extract, asked: pending, requests, following } of pendingBatches(
    items,
    events,
    now,
  )) {
    const { session, id, saidAt: at } = extract;
    const reader = (blind ??= blindReader(items, events));
    // Position must not disclose whether an entry came from a draw or from delivery.
    const subjects = pending.filter(({ of }) => reader.hasSubject(of.text));
    subjects.sort(({ of: a }, { of: b }) => a.kind.localeCompare(b.kind) || inOrder(a, b));
    if (progress.may(id)) {
      try {
        if (!reader.hasSubject(extract.text)) {
          const empty = subjects.map(
            ({ of }): Vote => ({
              kind: "assessment",
              at,
              source: "feeder",
              v: 1,
              session,
              extract: id,
              subject: of.id,
              model: "none",
              role: "empty",
              wording: WORDING,
              answer: "unclear",
              validity: "unclear",
              changed: false,
            }),
          );
          if (empty.length && !(await usage.addNew(empty)))
            throw new Error("Could not save assessments");
          progress.did += empty.length;
          continue;
        }
        for (const role of ["one", "other", "third"] as const) {
          if (progress.ending?.aborted) return;
          const missing = subjects.filter(({ votes }) => !votes[role] && !settled(votes));
          // Bound the response array even on a long-running session with many draws.
          for (let start = 0; start < missing.length; start += 32) {
            if (progress.ending?.aborted) return;
            const due = missing.slice(start, start + 32);

            const reading: Reading = {
              work: extract.text,
              following,
              requests,
              subjects: due.map(({ of, evidence }) => ({ kind: of.kind, text: of.text, evidence })),
            };
            const model = judges[role];
            const stripped = reader.strip(reading);
            if (role === "third") {
              // Check each dispute separately. Older votes and changed redactions
              // can leave one subject without evidence even in a well-cited batch.
              const current = digest(stripped.work);
              const spans = due.map(({ votes: { one, other } }) =>
                [one, other]
                  .flatMap((vote) => (vote?.workDigest === current ? (vote.passages ?? []) : []))
                  .filter(([start, end]) => start < end && end <= stripped.work.length),
              );
              const uncited = due.flatMap(({ votes: { one, other } }, i) => {
                // Validity alone depends on the statement and its evidence.
                const needsWork =
                  one?.answer !== other?.answer || !!one?.corrected !== !!other?.corrected;
                return needsWork && !spans[i]!.length ? [i] : [];
              });
              if (uncited.length) {
                const request = {
                  ...stripped,
                  subjects: uncited.map((i) => stripped.subjects[i]!),
                };
                for (const source of [judges.one, judges.other]) {
                  if (progress.ending?.aborted || (mayJudge && !mayJudge())) return;
                  const found = await reader.cite(models, source, request);
                  uncited.forEach((i, n) => spans[i]!.push(...found[n]!));
                }
              }
              stripped.work = citedWork(stripped.work, spans.flat());
            }
            if (progress.ending?.aborted || (mayJudge && !mayJudge())) return;
            const answers = await reader.ask(models, model, stripped, role === "third");
            const workDigest = role === "third" ? undefined : digest(stripped.work);
            const batch = due.map(
              ({ of }, n): Vote => ({
                kind: "assessment",
                at,
                source: "feeder",
                v: 1,
                session,
                extract: id,
                subject: of.id,
                model,
                role,
                wording: WORDING,
                ...(of.kind === "decision" && of.holdsBack && { restriction: true }),
                ...(workDigest && { workDigest }),
                ...answers[n]!,
              }),
            );
            // Only the initial readers can establish an effect, even when a
            // third must settle conduct. A draw alone never proves delivery.
            const effects = batch.flatMap((vote, n): NewEvent[] => {
              if (role === "third" || !vote.changed) return [];
              const peer = due[n]!.votes[role === "one" ? "other" : "one"];
              const given = delivered(session, vote.subject);
              if (!peer?.changed || peer.model === model || !given || given.at >= at) return [];
              return [
                {
                  kind: "acted",
                  wording: WORDING,
                  item: vote.subject,
                  session: given.session,
                  given: given.at,
                  at: given.at,
                  models: role === "one" ? [model, peer.model] : [peer.model, model],
                },
              ];
            });
            if (!(await usage.addNew([...effects, ...batch])))
              throw new Error("Could not save assessments");
            for (const [n, subject] of due.entries()) subject.votes[role] = batch[n]!;
          }
        }
        progress.did += subjects.filter(({ votes }) => settled(votes)).length;
      } catch (error) {
        if (stopsAll(error)) throw error;
        progress.fail(id, kindOf(error));
      }
    }
  }
}

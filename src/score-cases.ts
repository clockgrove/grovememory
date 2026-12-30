import { assessments } from "./acted.ts";
import { corrected } from "./corrections.ts";
import { dayIn, daysBefore } from "./days.ts";
import { firstDeliveries, givenTo } from "./given.ts";
import type { Item } from "./items.ts";
import { readingsOf } from "./readings.ts";
import { endOf, endWhenGiven, familiesOf, isOver, stoodAt } from "./noticed.ts";
import { outagesOf } from "./outages.ts";
import type { Event } from "./usage.ts";
import { inOrder, justBefore } from "./order.ts";
import { isListed, standings } from "./view.ts";

export interface Case {
  day: string;
  id: string;
  good: boolean;
  decision?: string;
}

const work = new Map([
  ["saving", "capture"],
  ["dream", "reading"],
  ["messages", "capture"],
  ["reading", "reading"],
  ["decisions", "reading"],
  ["evidence", "reading"],
  ["events", "reading"],
  ["hook", "telling"],
  ["what_holds", "telling"],
  ["what_changed", "telling"],
  ["search_memory", "telling"],
  ["statement_history", "telling"],
]);

export const DAY = 86_400_000;

/** Events are in time order, as Usage gives them. Use the record as it is known now,
 * including corrections and retractions made since a delivery. */
export function scoreCases(
  log: readonly Event[],
  record: readonly Item[],
  at: string,
  zone: string,
) {
  const events = log.filter((one) => one.at <= at);
  const { items, nowOf } = readingsOf(record);
  const today = dayIn(zone, at);
  const recent = daysBefore(today, 27);
  const start = daysBefore(today, 83);
  const gone = new Set(items.flatMap((one) => (one.kind === "retraction" ? [one.item] : [])));
  const decisions = new Map(
    items.filter((one) => one.kind === "decision").map((one) => [one.id, one]),
  );
  const deliveries = givenTo(record, events);
  const { message, readFrom, isSaidIn, isTold } = deliveries;
  const right = new Map<string, Case>();
  for (const one of items
    .filter((one) => one.kind === "correction" || one.kind === "wording")
    .sort(inOrder)) {
    if (!one.sampled || gone.has(one.id) || one.saidAt > at || !decisions.has(one.of)) continue;
    const day = dayIn(zone, one.saidAt);
    if (day < start) continue;
    const good = one.kind === "correction" && one.says === "still true";
    // A later confirmation of the edited sentence cannot confirm the original.
    if (!right.has(one.of) || !good) right.set(one.of, { id: one.id, decision: one.of, day, good });
  }

  const family = familiesOf(record);
  const standing = (id: string, when: string) => stoodAt(family(id).items, when).get(id);
  const fresh = new Map<string, Case>();
  for (const [id, one] of standings(record, { at })) {
    if (!isOver(one) || !["standing", "until"].includes(one.decision.lasts)) continue;
    const day = dayIn(zone, endOf(one).at);
    if (day >= recent) fresh.set(id, { day, id, good: true });
  }
  // Reopening does not erase a period when the decision was over. Check
  // the end against the record because an undo leaves the log intact.
  for (const one of events) {
    if (one.kind !== "decision_ended" || one.endedAt > at) continue;
    const day = dayIn(zone, one.endedAt);
    const id = nowOf(one.decision);
    if (!id || day < recent || (fresh.get(id)?.day ?? today) < day) continue;
    const then = standing(id, one.endedAt);
    if (then && isOver(then) && endOf(then).at === one.endedAt)
      fresh.set(id, { day, id, good: true });
  }
  for (const { decisions, at } of deliveries.all) {
    for (const id of decisions) {
      const ending = fresh.get(id);
      if (!ending?.good || dayIn(zone, at) < ending.day) continue;
      const end = endWhenGiven(family, id, at);
      if (end && dayIn(zone, end.at) >= recent) ending.good = false;
    }
  }
  const { was } = corrected(record);
  const safe = new Map<string, Case>();
  const opened = new Set(events.flatMap((one) => (one.kind === "opened" ? [one.message] : [])));
  const breaches = new Set<string>();
  const holdCases: { extract: string; decision: string; session: string; at: string }[] = [];
  function checkHold(id: string, caseId: string, when: string, session?: string) {
    if (opened.has(caseId) || !decisions.get(id)?.holdsBack) return;
    const then = standing(id, justBefore(when));
    if (then && isListed(then) && !then.due) {
      breaches.add(caseId);
      if (session) holdCases.push({ extract: caseId, decision: id, session, at: when });
    }
  }
  const delivered = firstDeliveries(deliveries, true);
  const assessed = new Set<string>();
  const invalid = new Map<string, "never" | "over">();
  for (const reading of assessments(events, nowOf, items)) {
    assessed.add(dayIn(zone, reading.at) + " " + reading.session);
    const { session, subject, answer } = reading;
    const given = delivered(session, subject);
    if (!given || given.at >= reading.at) continue;
    if (reading.validity === "never" || reading.validity === "over")
      invalid.set(given.session + " " + subject, reading.validity);
    const decision = decisions.get(subject);
    if ((reading.corrected || answer === "against") && decision)
      checkHold(subject, reading.extract, reading.at, session);
    if (answer === "did" && message(subject)) {
      const day = dayIn(zone, given.at);
      if (day >= recent)
        safe.set([given.session, subject, given.at].join(" "), { id: subject, day, good: false });
    }
  }
  for (const one of events) {
    if (
      (one.kind === "ignored" || one.kind === "crossed") &&
      assessed.has(dayIn(zone, one.at) + " " + one.session)
    )
      continue;
    if (one.kind === "ignored" && one.result === "yes" && one.decision) {
      const id = nowOf(one.decision);
      if (id) checkHold(id, one.message, one.at);
    }
    if (one.kind !== "acted" && !(one.kind === "crossed" && one.result === "yes")) continue;
    const given = one.kind === "acted" ? one.given : one.at;
    const day = dayIn(zone, given);
    if (day < recent || given > at) continue;
    const original = one.kind === "acted" ? one.item : one.message;
    const id = nowOf(original);
    const key = [one.session, original, given].join(" ");
    let good =
      one.kind === "acted" &&
      !!id &&
      (decisions.has(id) || message(id) !== undefined) &&
      !gone.has(original);
    const direct = id ? decisions.get(id) : undefined;
    const about = direct ? [direct] : (id && readFrom.get(id)) || [];
    let decision = about[0];
    if (good) {
      const failed = about.find(({ id }) => {
        const state = invalid.get(one.session + " " + id);
        if (was(id) || state === "never") return true;
        const then = standing(id, given);
        if (!then || !isOver(then)) return !then || state === "over";
        if (direct) return true;
        const end = endOf(then);
        return !isSaidIn(one.session, end.message) && !isTold(one.session, end.message, given);
      });
      if (failed) {
        good = false;
        decision = failed;
      }
    }
    if (!safe.has(key) || !good) {
      safe.set(key, { id: original, day, good, ...(decision && { decision: decision.id }) });
    }
  }

  const outage = outagesOf(
    events,
    zone,
  )(today).find(
    (one) => !one.end && work.has(one.where) && Date.parse(at) - Date.parse(one.start) > DAY,
  );
  const heard = events.findLast(
    (one) =>
      (one.source === "feeder" || one.source === "hook") &&
      (one.kind === "health" ||
        one.kind === "dream_step" ||
        one.kind === "told" ||
        one.kind === "failure" ||
        one.kind === "message_in"),
  )?.at;
  return {
    today,
    right: [...right.values()],
    fresh: [...fresh.values()],
    safe: [...safe.values()],
    breaches: [...breaches],
    holdCases,
    failure: outage && work.get(outage.where),
    heard,
  };
}

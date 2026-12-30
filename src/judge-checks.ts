/** Only the owner's page has this log. Neither the record nor the day's notifications read it. */
import { createHash } from "node:crypto";
import { blindReader } from "./acted.ts";
import type { Daily } from "./daily.ts";
import { daysBefore } from "./days.ts";
import type { MemoryRecord } from "./record.ts";
import { Id, type Item } from "./items.ts";
import type { Storage } from "./storage.ts";

export const choices = ["yes", "no", "immaterial", "skip"] as const;
type Choice = (typeof choices)[number];
type Answer = {
  id: string;
  at: string;
  week: string;
  moment: string;
  version: string;
  against: boolean;
  choice: Choice;
};
type CheckEvent = Answer | { id: string; at: string; undo: string };
type Card = { id: string; decision: string; work: string };
export type Checks = { cards: Card[]; agreement?: number };
const hash = (...parts: string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const path = (id: string) => `checks/${id}.json`;

async function history(storage: Storage) {
  const events: CheckEvent[] = [];
  for (const file of await storage.list("checks")) {
    const text = await storage.read(file);
    if (!text) throw new Error("Missing check");
    events.push(JSON.parse(text));
  }
  const gone = new Set(events.flatMap((e) => ("undo" in e ? [e.undo] : [])));
  const answers = events
    .filter((e): e is Answer => "choice" in e && !gone.has(e.id))
    .sort((a, b) => a.at.localeCompare(b.at));
  return { answers, events };
}

export async function judgeChecks(
  storage: Storage,
  items: Item[],
  record: MemoryRecord,
  days: Daily[],
  today: string,
  at: string,
) {
  const { answers, events } = await history(storage);
  const week = daysBefore(today, Temporal.PlainDate.from(today).dayOfWeek - 1);
  const used = answers.filter((a) => a.week === week);
  const answered = answers.filter((a) => a.choice !== "skip");
  const recent = answered.slice(-24);
  const moments = days.flatMap((d) => d.moments ?? []).sort((a, b) => a.at.localeCompare(b.at));
  const version = days.at(-1)?.judge ?? moments.at(-1)?.version;
  const fresh = recent.toReversed().findIndex((a) => a.version !== version);
  const agree = recent.filter((a) => a.choice === (a.against ? "no" : "yes")).length;
  const typed = moments.filter((m) => m.corrected && m.version === version);
  const reliable = recent.length === 24 && agree >= 20 && (fresh === -1 || fresh >= 12);
  const checks: Checks = { cards: [] };
  if (reliable)
    checks.agreement = Math.round(
      (100 * (agree + typed.filter((m) => m.against).length)) / (24 + typed.length),
    );

  const seen = new Set(answers.map((a) => a.moment));
  const pool = moments
    .flatMap((m) => {
      const moment = hash(m.decision, m.extract);
      if (
        m.corrected ||
        seen.has(moment) ||
        m.version !== version ||
        !Id.safeParse(m.extract).success
      )
        return [];
      seen.add(moment);
      return [{ ...m, moment, rank: hash(week, moment) }];
    })
    .sort((a, b) => a.rank.localeCompare(b.rank));
  const limit = answered.length >= 24 ? 1 : 2;
  const selected = new Map<string, (typeof pool)[number]>();
  if (used.length < limit && pool.length) {
    const byId = new Map(items.map((i) => [i.id, i]));
    const { clean } = blindReader(items, []);
    // Replay the week's reservations before ranking any newly settled work.
    const draw = "check-draws/" + hash(week, version!);
    let slot = 0;
    // Random first draw, then the opposite side. A skipped card still uses a slot.
    let side = used[0] ? !used[0].against : limit === 1 ? !answers.at(-1)?.against : undefined;
    while (pool.length && selected.size + used.length < limit) {
      const file = draw + "-" + slot;
      const issued = await storage.read(file);
      let index = 0;
      if (issued !== undefined) {
        slot++;
        index = pool.findIndex((m) => m.moment === issued);
        if (index < 0) continue;
      } else if (side !== undefined) index = pool.findIndex((m) => m.against === side);
      const pick = pool.splice(Math.max(index, 0), 1)[0]!;
      const subject = byId.get(pick.decision);
      if (subject?.kind !== "decision") continue;
      // ServedRecord deliberately leaves extracts out of items(). Read only the draws.
      const extract = await record.get(pick.extract);
      if (extract?.kind !== "extract") continue;
      const decision = clean(subject.text);
      const work = clean(extract.text);
      if (!decision || !work) continue;
      if (issued === undefined) {
        if (!(await storage.create(file, pick.moment))) {
          // A concurrent page load chose this slot first. Read its choice.
          pool.splice(Math.max(index, 0), 0, pick);
          continue;
        }
        slot++;
      }
      const attempts = events.filter((e) => "moment" in e && e.moment === pick.moment).length;
      const id = hash(week, pick.moment, String(attempts));
      selected.set(id, pick);
      checks.cards.push({ id, decision, work });
      side = !pick.against;
    }
  }

  async function save(event: CheckEvent) {
    if (!(await storage.create(path(event.id), JSON.stringify(event)))) {
      const prior: CheckEvent = JSON.parse((await storage.read(path(event.id))) ?? "null");
      if (!prior || ("choice" in event && (!("choice" in prior) || prior.choice !== event.choice)))
        throw new Error("Check already answered");
    }
    return { id: event.id };
  }
  return {
    checks,
    async answer(id: string, choice: Choice) {
      const prior = answers.find((a) => a.id === id);
      if (prior?.choice === choice) return { id };
      const pick = selected.get(id);
      if (!pick) return;
      const { moment, against, version } = pick;
      return save({ id, at, week, moment, against, version, choice });
    },
    async undo(id: string) {
      if (!events.some((e) => e.id === id && "choice" in e)) return;
      return save({ id: id + "-undone", at, undo: id });
    },
  };
}

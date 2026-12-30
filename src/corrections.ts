/**
 * The person's own word on a decision, given with one tap: `correct` records it, and `undo` takes it
 * back. Neither asks a model. `corrected` says which corrections count, and `src/view.ts` works out
 * what holds with them.
 */
import { randomUUID } from "node:crypto";
import { canUndo, isDecision, writeOwnerItem } from "./owner.ts";
import { agreed } from "./doubt.ts";
import type { Correction, Decision, Item } from "./items.ts";
import { readingsOf } from "./readings.ts";
import type { MemoryRecord } from "./record.ts";
import { inOrder } from "./order.ts";

export interface Tap extends Pick<Correction, "of" | "says" | "from" | "sampled"> {
  /**
   * Made by whoever sends the tap, once for each. Sent again under the same id, as after a lost
   * connection, it is recorded once.
   */
  id?: string;
}

/** Records a tap, and gives it as the record has it. Throws when it was not saved. */
export async function correct(
  record: MemoryRecord,
  { id = `correction-${randomUUID()}`, of, says, from, sampled }: Tap,
): Promise<Correction> {
  if (!isDecision(await record.get(of))) throw new Error("There is no such decision to correct.");
  const tap = { of, says, from, sampled };
  const saidAt = new Date().toISOString();
  const saved = await writeOwnerItem(record, { id, kind: "correction", saidAt, ...tap, text: "" });
  if (saved.kind !== "correction") throw new Error("Expected a correction.");
  return saved;
}

/** Takes a correction back, as if it had never been made. Done twice, it is done once. */
export async function undo(record: MemoryRecord, correction: string): Promise<void> {
  if (!canUndo(await record.get(correction)))
    throw new Error("There is no such correction to undo.");
  const id = `${correction}-undone`;
  const saidAt = new Date().toISOString();
  await writeOwnerItem(record, { id, kind: "retraction", saidAt, item: correction, text: "" });
}

/** Whether it says what a decision was, and so counts at every time. The others count from the tap on. */
const isOfWhatItWas = ({ says }: Correction) => says === "wrong" || says === "only once";

/**
 * The corrections that count. The person's newest word on a decision wins: it is `wrong` or was `only
 * once` while that is the last thing they said of it, and what they said before then counts no more.
 */
export function corrected(every: readonly Item[]) {
  const { items } = readingsOf(every);
  const gone = new Set(items.flatMap((one) => (one.kind === "retraction" ? [one.item] : [])));
  const all = items
    .filter((item): item is Correction => item.kind === "correction" && !gone.has(item.id))
    .sort(inOrder);
  const byId = new Map(all.map((one) => [one.id, one]));
  const byDecision = Map.groupBy(all, ({ of }) => of);
  const decisions = new Map(
    items.flatMap((one) => (all.length && one.kind === "decision" ? [[one.id, one]] : [])),
  );

  const known = new Map<string, Correction | undefined>();
  /** The correction that says what a decision was, if one does. */
  const was = (id: string): Correction | undefined => {
    const decision = decisions.get(id);
    if (!decision || known.has(id)) return known.get(id);
    known.set(id, undefined);
    const found = isMoot(decision) ? undefined : find(decision);
    known.set(id, found);
    return found;
  };
  const find = ({ id, saidAt, does }: Decision) => {
    const mine = byDecision.get(id) ?? [];
    const last = mine.at(-1);
    // Said twice, it counts from the first time.
    if (last && isOfWhatItWas(last))
      return mine[mine.findLastIndex(({ says }) => says !== last.says) + 1];
    // One that had only said it again is the same line to the person, and would come up in its place.
    const said = does
      .filter(({ checked }) => agreed(checked) !== "no")
      .map(({ to, how }) => (how === "again" ? was(to) : undefined));
    const isSame = said.every(
      (one) => one && one.saidAt > saidAt && !(last && last.saidAt > one.saidAt),
    );
    return isSame ? said[0] : undefined;
  };
  /** Whether it was read from its message again for a correction that counts no more. */
  const isMoot = ({ after }: Pick<Decision, "after">): boolean => {
    if (after === undefined) return false;
    const of = byId.get(after)?.of;
    return of === undefined || was(of)?.id !== after;
  };

  const counting = all.filter((one) =>
    isOfWhatItWas(one) ? was(one.of)?.id === one.id : !was(one.of),
  );
  return { was, isMoot, counting, taps: counting.filter((one) => !isOfWhatItWas(one)) };
}

/** The owner's corrections. Neither a session note nor a model reading can create one. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { Id, type Item, type Decision, type ItemOf, Project } from "./items.ts";
import { inOrder } from "./order.ts";
import type { MemoryRecord, NewItem } from "./record.ts";

const fields = {
  id: Id.refine((id) => Id.safeParse(id + "-undone").success),
  text: z
    .string()
    .max(2000, "Use at most 2,000 characters.")
    .refine((text) => text.trim().length > 0, "Write a decision first."),
};
export const add = z.strictObject({
  ...fields,
  applies: z.union([z.literal("everywhere"), z.tuple([Project])]),
});
export const reword = z.strictObject({ ...fields, decision: Id, sampled: z.boolean().optional() });

export const audience = z.strictObject({ id: fields.id, decision: Id, all: z.boolean() });
export type Audience = z.infer<typeof audience>;

export type Add = z.infer<typeof add>;
export type Reword = z.infer<typeof reword>;

export const isDecision = (item?: Item): item is Decision | ItemOf<"addition"> =>
  item?.kind === "decision" || item?.kind === "addition";
export const canUndo = (item?: Item) =>
  item?.kind === "correction" || item?.kind === "addition" || item?.kind === "wording";

export class SentenceConflict extends Error {}

/** Only fields supplied by the owner count, in a fixed order across requests and sync. */
export function sentenceDigest(item: Item) {
  if (item.kind !== "addition" && item.kind !== "wording") return undefined;
  const scope =
    item.kind === "addition"
      ? item.applies
      : [
          item.of,
          !!item.sampled,
          ...(item.permissionAll === undefined ? [] : [item.permissionAll]),
        ];
  return createHash("sha256")
    .update(JSON.stringify([item.id, item.kind, item.text, scope]))
    .digest("hex");
}

export async function setAudience(record: MemoryRecord, { id, decision, all }: Audience) {
  const target = await record.get(decision);
  if (target?.kind !== "decision" || !target.permission) return undefined;
  await writeOwnerItem(record, {
    id,
    kind: "wording",
    of: decision,
    text: "",
    permissionAll: all,
    saidAt: new Date().toISOString(),
  });
  return { saved: id };
}

export async function writeSentence(record: MemoryRecord, sent: Add | Reword) {
  const { id, text } = sent;
  const common = { id, text, saidAt: new Date().toISOString() };
  if ("decision" in sent && !isDecision(await record.get(sent.decision))) return undefined;
  const item =
    "decision" in sent
      ? {
          ...common,
          kind: "wording" as const,
          of: sent.decision,
          ...(sent.sampled && { sampled: true }),
        }
      : { ...common, kind: "addition" as const, applies: sent.applies };
  await writeOwnerItem(record, item);
  return { saved: id };
}

export async function writeOwnerItem(
  record: MemoryRecord,
  item: Extract<NewItem, { kind: "addition" | "wording" | "correction" | "retraction" }>,
) {
  let candidate: Item | undefined;
  const written = await record.add(item, (redacted) => {
    candidate = redacted;
  });
  if (written) return written;
  const saved = candidate && (await record.matchingOwnerItem(candidate));
  if (saved) return saved;
  throw new SentenceConflict(
    item.kind === "correction"
      ? "Something else has this id, so the correction was not saved."
      : "Something else has this id.",
  );
}

/** An addition is its own source. It never enters the queue of messages to read. */
export function asDecision({
  id,
  text,
  saidAt,
  receivedAt,
  applies,
}: ItemOf<"addition">): Decision {
  return {
    kind: "decision",
    id,
    text,
    saidAt,
    receivedAt,
    applies,
    words: text,
    message: id,
    lasts: "standing",
    holdsBack: false,
    does: [],
  };
}

export function wordings(items: readonly Item[]) {
  const gone = new Set(items.flatMap((one) => (one.kind === "retraction" ? [one.item] : [])));
  return Map.groupBy(
    items
      .filter((one) => one.kind === "wording")
      .filter((one) => !gone.has(one.id))
      .sort(inOrder),
    (one) => one.of,
  );
}

/** Taps decide standing independently. Even a withdrawn row can show its wording. */
export function wordingFor(items: readonly Item[]) {
  const changes = wordings(items);
  return ({ id, text }: Decision) => {
    const versions = changes.get(id)?.filter((one) => one.permissionAll === undefined);
    const last = versions?.at(-1);
    if (!last || !versions) return undefined;
    return {
      id: last.id,
      text: last.text,
      previous: [text, ...versions.slice(0, -1).map((one) => one.text)],
    };
  };
}

/** The audience and the sentence can each change without disturbing the other. */
export function permissionScope(items: readonly Item[]) {
  const changes = wordings(items);
  return (decision: Decision): Decision => {
    if (!decision.permission) return decision;
    const all = changes
      .get(decision.id)
      ?.findLast((one) => one.permissionAll !== undefined)?.permissionAll;
    return all === undefined
      ? decision
      : { ...decision, permission: { ...decision.permission, all } };
  };
}

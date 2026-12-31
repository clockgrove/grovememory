/**
 * The record: every item as one Markdown file, written once, at `items/<day received>/<id>.md`.
 *
 * `ids/<id>` holds the time the id was first received. It is created before the item, so an id is
 * refused whatever day it comes back on. When a process stops between the two, the next add of that
 * id writes the item at the first one's path.
 *
 * Every item is redacted as it is added, so nothing here holds a private value. An item changes only
 * when it is redacted again, by `redo` here, or where it came from and `put` takes it in anew. Either
 * changes `redone/current`, which tells other processes to read the items again.
 *
 * Nothing leaves the record but by `erase`. `erased/<id>` then says that the id is not to come back,
 * and holds nothing. No id says anything of its item's text.
 */
import { redactMessage, type LongMessage } from "./long-message.ts";
import { forEach } from "./workers.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  fromMarkdown,
  Id,
  Item,
  idsOf,
  EXTRACT_LIMIT,
  type Kind,
  SkippedItem,
  textsOf,
  Time,
  toMarkdown,
  withTexts,
} from "./items.ts";
import { kindOf, SetupError, stopsAll } from "./failure.ts";
import { sentenceDigest } from "./owner.ts";
import { PLACEHOLDER, type Redactor } from "./redact.ts";
import type { Storage } from "./storage.ts";

type Unreceived<T> = T extends Item ? Omit<T, "receivedAt"> : never;
/** An item before the record takes it in. */
export type NewItem = Unreceived<Item> & LongMessage;
export type Refused = (item: NewItem, error: unknown) => Promise<void>;

/**
 * What a model writes from the record alone, and what code writes. Any name in it was already in the
 * record, where what is private has a placeholder, so no model has to read it for names again. A kind
 * that is not listed is read.
 */
const WRITTEN_FROM_THE_RECORD: readonly Kind[] = [
  "access",
  "copy",
  "reading",
  "decision",
  "evidence",
  "spending",
];

const claimOf = (id: string) => `ids/${Id.parse(id)}`;
const sentenceOf = (id: string) => `sentences/${Id.parse(id)}`;
const pathOf = (id: string, receivedAt: string) => `items/${receivedAt.slice(0, 10)}/${id}.md`;

/** The items that this one was made from. It is erased with any of them. */
function sourcesOf(item: NewItem): string[] {
  if (item.kind === "extract") return [...item.messages, ...item.decisions];
  if (item.kind === "reading") return [item.message];
  if (item.kind === "correction" || item.kind === "wording") return [item.of];
  if (item.kind === "retraction") return [item.item];
  if (item.kind !== "decision") return [];
  // A leaning that was taken up is written again under this id, in much the same words.
  const taken = item.does.flatMap(({ to }) => (item.id === `${to}-up` ? [to] : []));
  return [item.message, ...taken];
}

/** The items with these ids, and all that was made from them. */
export function madeFrom(items: readonly Item[], ids: Iterable<string>): Item[] {
  const found = new Set(ids);
  for (let before = -1; before < found.size; ) {
    before = found.size;
    for (const item of items) if (sourcesOf(item).some((id) => found.has(id))) found.add(item.id);
  }
  return items.filter(({ id }) => found.has(id));
}

export interface Redone {
  changed: number;
  /** How many items were left as they were, by kind of failure. No text is quoted. */
  failures: Record<string, number>;
}

/**
 * Told of each item just before it is written, and `again` when it is there and gets another text. What
 * it gives back is told whether it was written. When it throws, nothing is.
 */
export type Changing = {
  (item: Item, record: MemoryRecord, again: boolean): (isWritten: boolean) => void;
  /** Invalidate a copy even when only the erased id can be read. */
  removing?: (id: string, record: MemoryRecord) => (isWritten: boolean) => void;
  /** Wait for background copies to finish after a batch of changes. */
  over?: () => Promise<void>;
};

export class MemoryRecord {
  readonly #storage: Storage;
  readonly #redactor: Redactor;
  readonly #now: () => Date;
  readonly #refused: Refused | undefined;
  readonly #changing: Changing | undefined;
  /** By path, the item or just its receipt time when left out of memory. */
  readonly #kept = new Map<string, Item | string>();
  readonly #stamps = new WeakMap<Item, string>();
  #generation?: string;

  /** Taken before the read, never from a later version of a cached item. */
  stampOf(item: Item) {
    return this.#stamps.get(item);
  }
  readonly #skipped = new Map<string, SkippedItem>();
  onStrays?: (count: number) => Promise<void>;
  onSkipped?: (problem: SkippedItem) => Promise<void>;

  /** Only ids and reasons cross the sync boundary. */
  skippedItems() {
    return this.#skipped
      .values()
      .map(({ id, why }) => ({ id, why }))
      .toArray();
  }

  skipped(id: string) {
    return this.#skipped.values().find((problem) => problem.id === id);
  }

  #keyCheck: Promise<void> | undefined;
  /** How many ids were erased when all that was made from them was last seen to be gone. */
  #swept = 0;

  /** `refused` hears of each item that `add` or `put` throws for. */
  constructor(
    storage: Storage,
    redactor: Redactor,
    now = () => new Date(),
    refused?: Refused,
    changing?: Changing,
  ) {
    this.#storage = storage;
    this.#redactor = redactor;
    this.#now = now;
    this.#refused = refused;
    this.#changing = changing;
  }

  /**
   * The item as written, with its private values taken out, or undefined when its id is taken or it
   * was erased: nothing is written then. When redaction cannot run it throws, and nothing is written either:
   * a `SetupError` when no item can be added until the settings are put right.
   * A caller can recheck permission after slow redaction with stillAllowed.
   * If another write won the id, onDuplicate receives the redacted candidate.
   */
  add(
    item: NewItem,
    onDuplicate?: (candidate: Item) => void,
    stillAllowed?: () => Promise<boolean>,
  ): Promise<Item | undefined> {
    return this.#heard(item, () => this.#add(item, "add", onDuplicate, stillAllowed));
  }

  /**
   * For a record that is a copy of another one, which redacts its items again: adds the item, or puts
   * it in the place of the one that has its id, which keeps the time it was received. One of another
   * kind is left as it is. Otherwise it fails as `add` does, and then the old one stays.
   */
  put(item: NewItem): Promise<"added" | "changed" | "same" | "another kind" | "erased"> {
    return this.#heard(item, async () => {
      if (await this.#add(item, "put")) return "added";
      const old = await this.get(item.id);
      if (!old && (await this.erased()).includes(item.id)) return "erased";
      if (!old) throw this.skipped(item.id) ?? new Error(`Item ${item.id} could not be read.`);
      if (old.kind !== item.kind) return "another kind";
      const whole = Item.parse({ ...item, receivedAt: old.receivedAt });
      const next = await this.#redact(whole, (id) => this.get(id), "put");
      if (isDeepStrictEqual(old, next)) return "same";
      // Keep the first identity before the feeder replaces a name, even across later syncs.
      const original = sentenceDigest(old);
      if (original) await this.#storage.create(sentenceOf(old.id), original);
      await this.#replace(next);
      return "changed";
    });
  }

  /** Wait for background copies made from this record's writes. */
  async finishChanges(): Promise<void> {
    await this.#changing?.over?.();
  }

  /** Made once, only when claiming a server. A rejected record stays untouched. */
  async syncId(claim = false): Promise<string | undefined> {
    const saved = await this.#storage.read("record-id");
    if (saved !== undefined || !claim) return saved;
    const id = randomUUID();
    if (await this.#storage.create("record-id", id)) return id;
    return this.#storage.read("record-id");
  }

  /** Whether the item is here, or was and is not to come back. */
  async knows(id: string): Promise<boolean> {
    return (
      (await this.get(id)) !== undefined || !!this.skipped(id) || (await this.erased()).includes(id)
    );
  }

  /** The id of every item that was erased. */
  async erased(): Promise<string[]> {
    return (await this.#storage.list("erased")).map((path) => path.slice("erased/".length));
  }

  /**
   * Erases one or more items and all that was made from it, for good: their ids are refused from then on. What
   * a stop leaves is done by the next `finishErasing`, in any process.
   */
  async erase(given: string | readonly string[]): Promise<void> {
    for (const id of typeof given === "string" ? [given] : given)
      await this.#storage.create(`erased/${Id.parse(id)}`, "");
    this.#swept = 0;
    await this.finishErasing();
  }

  async finishErasing(): Promise<void> {
    const erased = await this.erased();
    if (erased.length === this.#swept) return;
    const all: Item[] = [];
    const targets = new Set(erased);
    await this.visitAll((item) => {
      if (this.retain(item) || targets.has(item.id) || sourcesOf(item).length) all.push(item);
    });
    for (const item of madeFrom(all, erased)) await this.#erase(item);
    // An exact tombstone also applies when we cannot read the item's metadata.
    for (const [path, { id }] of this.#skipped) {
      if (!targets.has(id)) continue;
      const changed = this.#changing?.removing?.(id, this);
      await this.#remove(id, path);
      changed?.(true);
    }
    await this.finishChanges();
    this.#swept = erased.length;
  }

  async #erase(item: Item) {
    await this.#storage.create(`erased/${item.id}`, "");
    const path = pathOf(item.id, item.receivedAt);
    const changed = this.#changing?.(item, this, true);
    await this.#remove(item.id, path);
    changed?.(true);
  }

  async #remove(id: string, path: string) {
    // The item last: as long as it is there, it is found again after a stop.
    await this.#storage.remove(sentenceOf(id));
    await this.#storage.remove(claimOf(id));
    for (const draft of await this.#storage.list("tmp"))
      if ((await this.#storage.read(draft))?.includes(id)) await this.#storage.remove(draft);
    await this.#storage.remove(path);
    this.#kept.delete(path);
    this.#skipped.delete(path);
  }

  /** Whether it, or what it was made from, was erased. Its own id is then refused too. */
  async #isErased(item: NewItem): Promise<boolean> {
    const erased = new Set(await this.erased());
    if (![item.id, ...sourcesOf(item)].some((id) => erased.has(id))) return false;
    if (!erased.has(item.id)) await this.#storage.create(`erased/${item.id}`, "");
    return true;
  }

  async #heard<T>(item: NewItem, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      await this.#refused?.(item, error);
      throw error;
    }
  }

  async #replace(item: Item) {
    const path = pathOf(item.id, item.receivedAt);
    // A newer writer may have replaced a cached item since the last scan.
    this.#kept.delete(path);
    if (!(await this.#read(path))) throw this.#skipped.get(path) ?? new Error("Item disappeared.");
    const changed = this.#changing?.(item, this, true);
    // Keep evidence of the replacement even if creating the pending notice fails.
    const generation = randomUUID();
    const notice = `redone/writing-${generation}`;
    await this.#storage.create(notice, "");
    try {
      await this.#storage.replace(path, toMarkdown(item));
    } finally {
      this.#kept.delete(path);
    }
    // Only a publication after the item write can cover it. Leave this separate
    // notice for redo even if a concurrent writer removes our cache permission.
    const pending = `redone/pending-${generation}`;
    await this.#storage.create(pending, "");
    // Before a writer reaches this point it still has to refresh. Revoke
    // cache retention only for writers that already have a recovery notice.
    const others = (await this.#notices()).filter(
      (path) => path.startsWith("redone/pending-") && path !== pending,
    );
    for (const other of others)
      await this.#storage.remove(other.replace("redone/pending-", "redone/writing-"));
    await this.#refresh();
    const previous = this.#generation;
    await this.#storage.replace("redone/current", generation);
    // This publication covers every item write whose pending notice we saw.
    for (const other of others) await this.#storage.remove(other);
    if (
      !others.length &&
      (await this.#storage.read(notice)) !== undefined &&
      previous === this.#generation
    ) {
      this.#generation = generation;
      this.#kept.delete(path);
    }
    await this.#storage.remove(notice);
    await this.#storage.remove(pending);
    changed?.(true);
  }

  async #add(
    item: NewItem,
    operation: "add" | "put",
    onDuplicate?: (candidate: Item) => void,
    stillAllowed?: () => Promise<boolean>,
  ): Promise<Item | undefined> {
    if (this.skipped(item.id) || (await this.#isErased(item))) return undefined;
    // Validate the entire shape with a provisional time. Redaction may take minutes.
    let whole = await this.#redact(
      Item.parse({ ...item, receivedAt: item.saidAt }),
      (id) => this.get(id),
      operation,
      undefined,
      item,
    );
    const kept = fromMarkdown(Buffer.from(toMarkdown(whole)).toString());
    if (!isDeepStrictEqual(kept, whole))
      throw new Error(`Item ${item.id} has text that a file cannot keep exactly.`);

    if (stillAllowed && !(await stillAllowed())) return undefined;
    const claim = claimOf(item.id);
    whole.receivedAt = Time.parse(this.#now().toISOString());
    if (!(await this.#storage.create(claim, whole.receivedAt)))
      whole = Item.parse({ ...whole, receivedAt: await this.#storage.read(claim) });
    const path = pathOf(whole.id, whole.receivedAt);
    const changed = this.#changing?.(whole, this, false);
    const isWritten = await this.#storage.create(path, toMarkdown(whole));
    changed?.(isWritten);
    if (!isWritten) {
      onDuplicate?.(whole);
      return undefined;
    }
    // It may have been erased meanwhile, by a process that did not see it here yet.
    if (!(await this.#isErased(whole))) return whole;
    await this.#erase(whole);
    await this.finishChanges();
    return undefined;
  }

  /**
   * Redacts items again after the word list or the patterns changed. It takes them as they were
   * first given, and changes nothing but the redaction. Then every other item of the record follows:
   * what the list now keeps is put back in it, and it is redacted again. One that fails stays as it
   * was until the next run. Throws at a failure that every item would meet.
   */
  async redo(items: Iterable<NewItem> | AsyncIterable<NewItem>): Promise<Redone> {
    try {
      return await this.#redo(items);
    } finally {
      await this.finishChanges();
    }
  }

  async #notices() {
    return (await this.#storage.list("redone")).filter(
      (path) => path.startsWith("redone/writing-") || path.startsWith("redone/pending-"),
    );
  }

  async #redo(items: Iterable<NewItem> | AsyncIterable<NewItem>): Promise<Redone> {
    const pending = await this.#notices();
    if (pending.length) {
      await this.#storage.replace("redone/current", randomUUID());
      for (const notice of pending) await this.#storage.remove(notice);
    }
    const saved = new Map((await this.items()).map((item) => [item.id, item]));
    const find = async (id: string) => saved.get(id);
    const known = new Map<string, Map<string, string>>();
    const given = new Set<string>();
    const restoredProjects = new Map<string, string>();
    const result: Redone = { changed: 0, failures: {} };
    const put = async (old: Item, whole: Item, source?: NewItem) => {
      const next = await this.#redact(whole, find, "redo", known, source);
      saved.set(next.id, next);
      if (isDeepStrictEqual(old, next)) return;
      await this.#replace(next);
      result.changed++;
    };
    const fail = (error: unknown) => {
      if (stopsAll(error)) throw error;
      const kind = kindOf(error);
      result.failures[kind] = (result.failures[kind] ?? 0) + 1;
    };

    for (const problem of this.#skipped.values()) fail(problem);
    await forEach(items, 8, async (item) => {
      const old = saved.get(item.id);
      if (!old) return;
      given.add(item.id);
      const whole = Item.parse({ ...item, receivedAt: old.receivedAt });
      const projects = await this.#redactor.projects();
      const blank = (one: Item) => withTexts(one, () => "-", projects.identity);
      if (isDeepStrictEqual(blank(old), blank(whole))) {
        // A decision can still refer to the placeholder after its message's project is released.
        withTexts(
          whole,
          (text) => text,
          (name) => {
            restoredProjects.set(projects.identity(name), name);
            return name;
          },
        );
        await put(old, whole, item).catch(fail);
      } else fail(Object.assign(new Error("It is another item."), { name: "MoreThanTextDiffers" }));
    });
    // What an item names is done before it, so that no quote of what was private is taken for a good one.
    const steps = new Map<string, number>();
    const stepOf = (item: Item): number => {
      const known = steps.get(item.id);
      if (known !== undefined) return known;
      steps.set(item.id, 0);
      const named = idsOf(item).flatMap((id) => saved.get(id) ?? []);
      const step = 1 + Math.max(-1, ...named.map(stepOf));
      steps.set(item.id, step);
      return step;
    };
    const rest = [...saved.values()].filter(({ id }) => !given.has(id));
    const inSteps = [...Map.groupBy(rest, stepOf)].sort(([a], [b]) => a - b);
    const restore = async (old: Item) => {
      const whole = withTexts(
        old,
        (text) => this.#redactor.restore(text),
        (name) => restoredProjects.get(name) ?? name,
      );
      await put(old, whole);
    };
    for (const [, some] of inSteps) await forEach(some, 8, (old) => restore(old).catch(fail));
    return result;
  }

  /**
   * The item without private values. A text that stands word for word in an item this one names has
   * been redacted there, and is kept as it is, so that a quote stays an exact quote.
   *
   * `known` is for `redo`: what was taken out of each item, by its id, to take out of those that name it.
   */
  async #redact(
    item: Item,
    find: (id: string) => Promise<Item | undefined>,
    operation: "add" | "put" | "redo",
    known?: Map<string, Map<string, string>>,
    source?: NewItem,
  ): Promise<Item> {
    // The first batch of messages can arrive together. Only one needs to claim the key.
    await (this.#keyCheck ??= this.#checkKey().catch((error) => {
      this.#keyCheck = undefined;
      throw error;
    }));
    const ids = idsOf(item);
    const named = (await Promise.all(ids.map(find))).filter((other) => other !== undefined);
    // A reader can finish writing after its input was redacted again. Its own settings
    // may still allow the old words. Both redo and put carry repairs whose placeholders can differ.
    if (operation === "add" && (item.kind === "decision" || item.kind === "reading")) {
      const message = named.find((source) => source.id === item.message);
      if (message?.kind === "message") {
        const stale = (quote: string, source: string) =>
          PLACEHOLDER.test(source) && !source.includes(quote);
        for (const { words, accepted } of item.kind === "decision" ? [item] : item.decisions) {
          if (stale(words, message.text) || (accepted && stale(accepted, message.answering ?? "")))
            throw new Error("Decision no longer quotes the redacted message.");
        }
      }
    }
    const sources = named.flatMap(textsOf);
    const isQuote = (text: string) => sources.some((source) => source.includes(text));
    const texts = textsOf(item);
    // An assistant can independently repeat words from a delivery.
    const open = item.kind === "extract" ? texts : texts.filter((text) => !isQuote(text));
    const mine = new Map(ids.flatMap((id) => [...(known?.get(id) ?? [])]));
    known?.set(item.id, mine);
    const fromRecord = WRITTEN_FROM_THE_RECORD.includes(item.kind) && named.length === ids.length;
    // The list or the models may see now what they missed in the record, so `redo` reads all.
    const readNames = known !== undefined || !fromRecord;
    const redacted = await redactMessage(source ?? item, open, (fields, formats) =>
      this.#redactor.redact(fields, { readNames, known: mine, formats }),
    );
    const next = new Map(open.map((text, at) => [text, redacted[at] ?? ""]));
    if (item.kind === "extract") {
      // Replacing a short private value with a placeholder can grow the body.
      const text = (next.get(item.text) ?? item.text).slice(0, EXTRACT_LIMIT).toWellFormed();
      return { ...item, text, session: next.get(item.session) ?? item.session };
    }
    return withTexts(item, (text) => next.get(text) ?? text, await this.#redactor.projects());
  }

  /** Check whole values together before clipping can hide the shape of a credential. */
  async shortenExtract(parts: { text: string; limit: number }[]) {
    const safe = await this.#redactor.redact(
      parts.map((part) => part.text),
      { readNames: false },
    );
    return parts
      .map(({ limit }, i) => safe[i]?.slice(0, limit))
      .join("\n")
      .slice(0, EXTRACT_LIMIT)
      .toWellFormed();
  }

  /** One key for the whole record: with another, one value would get two placeholders. */
  async #checkKey() {
    const keyName = await this.#redactor.keyName();
    const saved = async () => this.#storage.read("redaction-key");
    if (
      keyName !== undefined &&
      (await saved()) !== keyName &&
      !(await this.#storage.create("redaction-key", keyName))
    )
      if ((await saved()) !== keyName)
        throw new SetupError(
          "The record was redacted with another key. Use that key, or a new record.",
        );
  }

  /** Return the original write on a retry, including its original timestamps. */
  async matchingOwnerItem(candidate: Item) {
    const saved = await this.get(candidate.id);
    if (!saved || saved.kind !== candidate.kind) return undefined;
    if (candidate.kind === "correction" && saved.kind === "correction") {
      return saved.of === candidate.of &&
        saved.says === candidate.says &&
        saved.from === candidate.from &&
        saved.sampled === candidate.sampled
        ? saved
        : undefined;
    }
    if (candidate.kind === "retraction" && saved.kind === "retraction")
      return saved.item === candidate.item ? saved : undefined;
    const digest = sentenceDigest(candidate);
    if (
      digest &&
      (digest === sentenceDigest(saved) ||
        digest === (await this.#storage.read(sentenceOf(saved.id))))
    )
      return saved;
    return undefined;
  }

  async #refresh() {
    const generation = await this.#storage.read("redone/current");
    if (generation !== this.#generation) {
      this.#kept.clear();
      this.#generation = generation;
    }
  }

  async get(id: string): Promise<Item | undefined> {
    await this.#refresh();
    const receivedAt = await this.#storage.read(claimOf(id));
    return receivedAt === undefined
      ? undefined
      : ((await this.#read(pathOf(id, receivedAt))) ?? undefined);
  }

  /** Items left on disk remain available for direct reads, sync and erasure. */
  protected retain(_item: Item): boolean {
    return true;
  }

  /** Read just the paths newly found by the local search copy, with the usual path checks. */
  async additions(paths: string[]) {
    await this.#refresh();
    const items: Item[] = [];
    let complete = true;
    await forEach(paths.entries(), 8, async ([i, path]) => {
      const item = await this.#read(path);
      if (item) items[i] = item;
      else complete = false;
    });
    return complete ? items : undefined;
  }

  /** Every retained item, by the day received. Skip unreadable items unless completeness is required. */
  async items({ requireComplete = false, readOnly = false, fresh = false } = {}): Promise<Item[]> {
    if (fresh) this.#kept.clear();
    const items: Item[] = [];
    await this.#visit((item) => items.push(item), undefined, requireComplete, readOnly);
    return items;
  }

  protected visitAll(visit: (item: Item) => void, since = "") {
    return this.#visit(visit, since);
  }

  async #visit(
    visit: (item: Item) => void,
    since?: string,
    requireComplete = false,
    readOnly = false,
  ) {
    const marks = readOnly ? [] : await this.#storage.list("redone");
    // Retire per-item notices left by earlier writers. Only the generation is needed now.
    for (const mark of marks) {
      if (/^redone\/[0-9a-f-]{36}$/.test(mark)) await this.#storage.remove(mark);
    }
    await this.#refresh();
    const paths = new Set(await this.#storage.list("items"));
    for (const path of this.#kept.keys()) if (!paths.has(path)) this.#kept.delete(path);
    for (const path of this.#skipped.keys()) if (!paths.has(path)) this.#skipped.delete(path);
    let strays = 0;
    for (const path of paths) {
      const kept = this.#kept.get(path);
      if (typeof kept === "string" && (since === undefined || kept <= since)) continue;
      const item = await this.#read(path);
      if (item === null) strays++;
      if (item && (since === undefined ? this.retain(item) : item.receivedAt > since)) visit(item);
      else if (requireComplete && this.#skipped.has(path)) throw this.#skipped.get(path);
    }
    await this.onStrays?.(strays);
  }

  /** null for a stray path, undefined for a missing or skipped item. */
  async #read(path: string): Promise<Item | undefined | null> {
    const kept = this.#kept.get(path);
    if (kept && typeof kept !== "string") return kept;
    if (typeof kept === "string") this.#kept.delete(path);
    const id = /^items\/\d{4}-\d\d-\d\d\/([^/]+)\.md$/.exec(path)?.[1];
    if (!id || !Id.safeParse(id).success) return null;
    try {
      const generation = this.#generation;
      const stamp = this.#storage.stamp?.(path);
      const markdown = await this.#storage.read(path);
      this.#skipped.delete(path);
      if (markdown === undefined) return undefined;
      const item = fromMarkdown(markdown);
      if (pathOf(item.id, item.receivedAt) !== path) throw new Error("Its path is another item's.");
      if (stamp) this.#stamps.set(item, stamp);
      // An old read that finishes after a refresh must not repopulate the cache.
      if (generation === this.#generation)
        this.#kept.set(path, this.retain(item) ? item : item.receivedAt);
      return item;
    } catch (cause) {
      const problem = SkippedItem.from(id, cause);
      this.#skipped.set(path, problem);
      await this.onSkipped?.(problem);
      return undefined;
    }
  }
}

/** Cursors, which name what the record held at one moment, and pages of a list. */
import { RefusedArgument } from "./failure.ts";
import { type Item, Time } from "./items.ts";

const EMPTY = "1970-01-01T00:00:00.000Z";

/**
 * The time the newest item was received, how many items there are, and when they were looked at.
 * Items only leave the record when they are erased, so the same count of items up to that time means
 * the same items. What is old depends on when one looks.
 */
export function cursorOf(items: readonly Item[], now: string): string {
  const last = items.reduce((at, { receivedAt }) => (receivedAt > at ? receivedAt : at), EMPTY);
  return `${last}_${items.length}_${now}`;
}

/**
 * The items the record held at a cursor, and when they were looked at. Throws when they cannot be
 * told: an item can reach the disk after one received later, from another process or an add that was
 * stopped and repeated.
 */
export function itemsAt(items: readonly Item[], cursor: string): { items: Item[]; now: string } {
  const [last = "", , now = ""] = cursor.split("_");
  const then = items.filter(({ receivedAt }) => receivedAt <= last);
  if (!Time.safeParse(now).success || cursorOf(then, now) !== cursor)
    throw new RefusedArgument(
      "This cursor cannot be used: it is not one this record gave, something received before it was stored after it, or something was erased since. Start again: call what_holds with no cursor, read every page, and use the cursor it returns.",
    );
  return { items: then, now };
}

/** About 8,000 tokens, which clients show whole. An entry that is longer has a page for itself. */
export const PAGE_CHARACTERS = 30_000;

/** An entry's text, and no more of it than a page has. */
export const cut = (text: string) =>
  text.length <= PAGE_CHARACTERS
    ? text
    : `${text.slice(0, PAGE_CHARACTERS).toWellFormed()}\n[CUT: this shows ${PAGE_CHARACTERS} of ${text.length} characters.]`;

export function pageOf<T>(entries: readonly T[], page: number) {
  const pages: T[][] = [[]];
  let size = 0;
  for (const entry of entries) {
    const length = JSON.stringify(entry).length;
    if (size && size + length > PAGE_CHARACTERS) {
      pages.push([]);
      size = 0;
    }
    pages.at(-1)?.push(entry);
    size += length;
  }
  const shown = pages[page - 1];
  if (!shown) throw new RefusedArgument(`There is no page ${page}: the list has ${pages.length}.`);
  return { entries: shown, total: entries.length, page, pages: pages.length };
}

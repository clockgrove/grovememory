import { byReceipt } from "./order.ts";
import type { Checker } from "./check.ts";
import { type ItemSummary, summaryOf } from "./item-summary.ts";
import type { Item } from "./items.ts";
import { type Changing, MemoryRecord, type NewItem, type Refused } from "./record.ts";
import type { Storage } from "./storage.ts";

/**
 * The record as the server keeps it. Each item is received after all that can be seen by then, so a
 * cursor and `since` never miss one: they are added one at a time, and the clock never stands still.
 */
export class ServedRecord extends MemoryRecord {
  #last: Promise<unknown> = Promise.resolve();

  /** Hears of each item that was said here, and not of one that the computer sent. */
  heard = () => {};

  static async open(files: Storage, checker: Checker, refused: Refused, changing: Changing) {
    let latest = 0;
    const now = () => {
      latest = Math.max(Date.now(), latest + 1);
      return new Date(latest);
    };
    const record = new ServedRecord(files, checker, now, refused, changing);
    await record.finishErasing();
    await record.visitAll(({ receivedAt }) => {
      latest = Math.max(latest, Date.parse(receivedAt));
    });
    return record;
  }

  protected override retain(item: Item) {
    return item.kind !== "spending" && item.kind !== "extract";
  }

  async summaries(since: string) {
    const items: ItemSummary[] = [];
    await this.visitAll((item) => items.push(summaryOf(item)), since);
    return items.sort(byReceipt);
  }

  override async add(...args: Parameters<MemoryRecord["add"]>) {
    const added = await this.#next(() => super.add(...args));
    if (added) this.heard();
    return added;
  }

  override put(item: NewItem) {
    return this.#next(() => super.put(item));
  }

  override erase(id: string | readonly string[]) {
    return this.#next(() => super.erase(id));
  }

  /** Every item, once none is being written. */
  settled() {
    return this.#next(() => this.items());
  }

  #next<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#last.then(work);
    this.#last = done.catch(() => {});
    return done;
  }
}

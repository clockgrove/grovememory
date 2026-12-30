import { writeWhole } from "./whole-file.ts";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dayOf } from "./retry.ts";

function read(path: string) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export function judgingLimit(settings: string) {
  const value = read(join(settings, "judging-limit")) ?? "0.50";
  const limit = Number(value);
  if (!value.trim() || !Number.isFinite(limit) || limit < 0)
    throw new Error("Invalid judging limit.");
  return limit;
}

/** The feeder and hooks each append one line per charge. Neither can cache the day's total. */
export class DaySpending {
  readonly #folder: string;
  readonly limit: number;
  readonly #now: () => Date;

  constructor(
    settings: string,
    most = Number.POSITIVE_INFINITY,
    now = () => new Date(),
    folder = "spent",
  ) {
    this.#folder = join(settings, folder);
    this.limit = most;
    this.#now = now;
  }

  /** Only the feeder publishes the limit. A hook sees either complete setting during a restart. */
  static async publish(settings: string, most?: number, now?: () => Date) {
    const day = new DaySpending(settings, most, now);
    mkdirSync(day.#folder, { recursive: true, mode: 0o700 });
    const path = join(settings, "spending-limit");
    await writeWhole(path, String(day.limit));
    return day;
  }

  static forHook(settings: string) {
    const most = Number(read(join(settings, "spending-limit")) ?? Infinity);
    if (!(most > 0)) throw new Error("Invalid spending limit.");
    return new DaySpending(settings, most);
  }

  add(usd: number, at = this.#now()) {
    if (!usd) return;
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    appendFileSync(join(this.#folder, dayOf(at)), `${usd}\n`, { mode: 0o600 });
  }

  isOver(): boolean {
    if (!Number.isFinite(this.limit)) return false;
    const lines = read(join(this.#folder, dayOf(this.#now())))?.split("\n") ?? [];
    // Kahan summation keeps many small charges from rounding down just below the limit.
    let total = 0;
    let rounding = 0;
    for (const line of lines) {
      const charge = (Number(line) || 0) - rounding;
      const next = total + charge;
      rounding = next - total - charge;
      total = next;
    }
    return total >= this.limit;
  }
}

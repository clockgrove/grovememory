/** When what failed is tried again, by a clock that tests can move. */

export interface Clock {
  now(): Date;
  /** Calls once after so many milliseconds, unless what it gives back is called before. */
  after(ms: number, call: () => void): () => void;
}
export const systemClock: Clock = {
  now: () => new Date(),
  after(ms, call) {
    const timer = setTimeout(call, ms);
    return () => clearTimeout(timer);
  },
};

export const dayOf = (time: Date) => time.toISOString().slice(0, 10);
export const nextDay = (time: Date) => Date.parse(dayOf(time)) + 24 * 60 * 60 * 1000;

/**
 * What fails is tried again with whatever is new, and else after as long as it has been failing. So a
 * short failure is soon over, a long one is asked about less and less, and no time is made up.
 */
export class Retry {
  /** Its time has come. */
  isDue = false;
  #since: number | undefined;
  #cancel = () => {};
  readonly #clock: Clock;
  readonly #ask: () => void;

  constructor(clock: Clock, ask: () => void) {
    this.#clock = clock;
    this.#ask = ask;
  }

  /** After a run that began at `from`. */
  ended(hasFailed: boolean, from: number) {
    this.stop();
    this.isDue = false;
    if (!hasFailed) {
      this.#since = undefined;
      return;
    }
    this.#since ??= from;
    const now = this.#clock.now();
    const wait = now.getTime() - this.#since;
    if (now.getTime() + wait >= nextDay(now)) return; // a new day tries all again
    this.#cancel = this.#clock.after(wait, () => {
      this.isDue = true;
      this.#ask();
    });
  }

  stop() {
    this.#cancel();
  }
}

/** Pauses belong to one feeder job and survive new work and the change of day. */
export class Pauses {
  readonly #timers = new Map<string, () => void>();

  has(step: string) {
    return this.#timers.has(step);
  }

  start(step: string, clock: Clock, wake: () => void) {
    this.#timers.set(
      step,
      clock.after(60 * 60 * 1000, () => {
        this.#timers.delete(step);
        wake();
      }),
    );
  }

  stop() {
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
  }
}

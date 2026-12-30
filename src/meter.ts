/** Counts what hosted models are asked and charge, and stops asking when a run may spend no more. */
import { questions } from "./questions.ts";
import { Stopped } from "./failure.ts";
import type { Spending } from "./items.ts";
import type { Models } from "./models.ts";

/** What one model was asked and charged. */
export type Charge = Spending["models"][number];

export class Meter {
  /** In dollars, of all that `openModels` told `spent` about. */
  total = 0;
  readonly #most: number;
  #charges = new Map<string, Charge>();
  readonly #pending = new Set<Promise<unknown>>();
  #stop: string | undefined;

  /** `most` is how many dollars may be spent. Calls under way when it is reached are finished. */
  constructor(most = Number.POSITIVE_INFINITY) {
    this.#most = most;
  }

  /** Asks no more: every call from now on throws a `Stopped` that says why. */
  stop(why: string) {
    this.#stop ??= why;
  }

  /** For `openModels`, which says here what a call cost. */
  readonly spent = (model: string, usd: number) => {
    this.total += usd;
    this.#of(model).usd += usd;
    if (this.total >= this.#most) this.stop("The spending limit is reached.");
  };

  /** The same models, counted. */
  counted(models: Models): Models {
    const askOne = <T>(call: () => Promise<T>) =>
      this.#track(questions.getStore()?.ask(call) ?? call());
    return {
      answer: (model, ask) =>
        askOne(() => {
          this.#count(model, ask.instructions, ask.prompt);
          return models.answer(model, ask);
        }),
      choose: (model, ask) =>
        askOne(() => {
          this.#count(model, ask.text, ask.question, ...Object.entries(ask.choices).flat());
          return models.choose(model, ask);
        }),
      chooseEach: (model, ask) =>
        askOne(() => {
          const choices = Object.entries(ask.choices).flat();
          this.#count(model, ask.rules, ask.text, ...ask.questions.flatMap((q) => [q, ...choices]));
          return models.chooseEach(model, ask);
        }),
    };
  }

  #track<T>(call: Promise<T>): Promise<T> {
    this.#pending.add(call);
    return call.finally(() => this.#pending.delete(call));
  }

  /** A failed request can end a batch while its siblings are still incurring charges. */
  async finish() {
    await Promise.allSettled(this.#pending);
  }

  /** What was charged since this was last called. */
  take(): Charge[] {
    const charges = [...this.#charges.values()];
    this.#charges = new Map();
    return charges;
  }

  #of(model: string): Charge {
    let charge = this.#charges.get(model);
    if (!charge) this.#charges.set(model, (charge = { model, calls: 0, characters: 0, usd: 0 }));
    return charge;
  }

  #count(model: string, ...sent: unknown[]) {
    if (this.#stop !== undefined) throw new Stopped(this.#stop);
    const charge = this.#of(model);
    charge.calls++;
    charge.characters += sent.reduce<number>((sum, text) => sum + String(text).length, 0);
  }
}

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { RequestRefused, statusOf } from "./failure.ts";

/** One step, including its retries. Saving and reading can be asking at the same time. */
export const questions = new AsyncLocalStorage<Questions>();

export class Questions {
  readonly stopped = new AbortController();
  readonly tag = randomUUID();
  readonly refused = new Map<string, number>();
  readonly #opening = Promise.withResolvers<void>();
  #started = 0;
  #refused = 0;
  #continue = false;

  /** Remember no prompt or reply, only which service already refused this request. */
  key(service: string, model: string, request: unknown) {
    return createHash("sha256")
      .update(JSON.stringify([service, model, request]))
      .digest("hex");
  }

  /** Hold back question eleven only while all of the first ten might still be refused. */
  async ask<T>(call: () => Promise<T>): Promise<T> {
    if (!this.#continue && ++this.#started > 10) {
      await this.#opening.promise;
      if (this.stopped.signal.aborted) throw new RequestRefused();
    }
    try {
      const answer = await call();
      if (!this.#continue) this.#allow();
      return answer;
    } catch (error) {
      const status = statusOf(error);
      if (error instanceof RequestRefused || status === 400 || status === 422) {
        if (!this.#continue && ++this.#refused === 10) {
          this.stopped.abort();
          this.#opening.resolve();
        }
        throw error instanceof RequestRefused ? error : new RequestRefused();
      }
      this.#allow();
      throw error;
    }
  }

  #allow() {
    this.#continue = true;
    this.#opening.resolve();
  }
}

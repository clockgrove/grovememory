import type { R2Bucket } from "@cloudflare/workers-types";
import { z } from "zod";

export const SESSIONS = "/v1/sessions";
export const report = z.strictObject({
  sessions: z.array(
    z.strictObject({
      id: z.string().regex(/^[A-Za-z0-9][\w-]*$/),
      applied: z.string(),
    }),
  ),
  judgingLimit: z.number().nonnegative().optional(),
  limit: z.number().positive().optional(),
});

export interface Switch {
  id: string;
  on: boolean;
  revision: string;
  pending: boolean;
}
export interface Panel {
  sessions: Switch[];
  judgingLimit?: number | undefined;
  limit?: number | undefined;
}

const key = "control/sessions.json";

/** The sole Worker object serializes feeder reports with taps, including the bucket write. */
export class SessionSwitches {
  #last: Promise<unknown> = Promise.resolve();
  readonly #bucket: R2Bucket;
  constructor(bucket: R2Bucket) {
    this.#bucket = bucket;
  }

  async read(): Promise<Panel> {
    return (await (await this.#bucket.get(key))?.json<Panel>()) ?? { sessions: [] };
  }

  #change<T>(update: (panel: Panel) => T) {
    const next = this.#last.then(async () => {
      const panel = await this.read();
      const before = JSON.stringify(panel);
      const result = update(panel);
      const after = JSON.stringify(panel);
      if (before !== after) await this.#bucket.put(key, after);
      return result;
    });
    this.#last = next.catch(() => {});
    return next;
  }

  publish({ sessions, limit, judgingLimit }: z.infer<typeof report>) {
    return this.#change((panel) => {
      const old = new Map(panel.sessions.map((one) => [one.id, one]));
      panel.limit = limit;
      panel.judgingLimit = judgingLimit;
      panel.sessions = sessions.map(({ id, applied }) => {
        const { on, revision } = old.get(id) ?? { on: true, revision: "" };
        return { id, on, revision, pending: revision !== applied };
      });
      return panel.sessions;
    });
  }

  turn(id: string, on: boolean) {
    return this.#change((panel) => {
      const one = panel.sessions.find((one) => one.id === id);
      if (!one) return undefined;
      if (one.on !== on) Object.assign(one, { on, revision: crypto.randomUUID(), pending: true });
      return one;
    });
  }
}

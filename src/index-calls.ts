/** One line in the Worker's log for each call to the search index's server, with nothing of what it had. */
import { kindOf } from "./failure.ts";

export const INDEX_CALL = "index_call";
/** What is undefined was not in the answer. */
export interface IndexCall {
  event: typeof INDEX_CALL;
  at: string;
  /** As GroveIndex names it, such as `put`. */
  operation: string;
  ms: number;
  status?: number;
  /** GroveIndex's code of an error, or the kind of failure when there was no answer. */
  code?: string;
  /** The `Server-Timing` header: how long each stage took, in milliseconds. */
  timing?: string;
  /** The same as in the line that the server itself writes. */
  requestId?: string;
  /** How often the server stopped by itself and was started again. `status` says it. */
  restarts?: number;
}

/** `send`, with such a line for each call. */
export const logged =
  (send: typeof fetch): typeof fetch =>
  async (input, init) => {
    const from = Date.now();
    const operation = new URL(input instanceof Request ? input.url : input).pathname
      .split("/")
      .at(-1);
    const say = (how: Partial<IndexCall>) => {
      const at = new Date(from).toISOString();
      console.log(JSON.stringify({ event: INDEX_CALL, at, operation, ...how }));
    };
    try {
      const answer = await send(input, init);
      const ms = Date.now() - from;
      const isRead = !answer.ok || operation === "status";
      const said = isRead
        ? await answer
            .clone()
            .json()
            .catch(() => {})
        : undefined;
      const { error, server } = (said ?? {}) as {
        error?: { code?: string };
        server?: { restarts?: number };
      };
      say({
        ms,
        status: answer.status,
        code: error?.code,
        timing: answer.headers.get("Server-Timing") ?? undefined,
        requestId: answer.headers.get("X-Request-Id") ?? undefined,
        restarts: server?.restarts,
      });
      return answer;
    } catch (error) {
      say({ ms: Date.now() - from, code: kindOf(error) });
      throw error;
    }
  };

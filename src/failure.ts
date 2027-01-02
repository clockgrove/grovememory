/** Which failures concern one item and which every item, and how to report one without private text. */

/** Every model service rejected this request as malformed. */
export class RequestRefused extends Error {
  override name = "RequestRefused";
}

/** Local recovery advice. Supply separate wording when the full error quotes private data. */
export class SessionError extends Error {
  readonly recovery: string;
  constructor(message: string, recovery = message) {
    super(message);
    this.recovery = recovery;
  }
}

/** A tool refused the request but remains available. */
export class RefusedArgument extends SessionError {}

/**
 * Nothing can be saved until someone puts it right: a key is missing or refused, or a settings file
 * is broken. Its message says what to do and never quotes an item. A long run stops at it, and goes
 * on past other errors.
 */
export class SetupError extends Error {
  override name = "SetupError";
}

/** Someone asked for no more: a spending limit was reached, or the run was interrupted. */
export class Stopped extends Error {
  override name = "Stopped";
}

/** Whether every other item would fail too. A failed system call means the disk or a file. */
export const stopsAll = (error: unknown) =>
  error instanceof SetupError ||
  error instanceof Stopped ||
  typeof (error as NodeJS.ErrnoException)?.syscall === "string";

/** The SDK's error after its last try holds what went wrong in it. */
const causeOf = (error: unknown): unknown =>
  (error as { lastError?: unknown } | undefined)?.lastError ?? error;

/** The status the service answered with, if it answered. */
export function statusOf(error: unknown): number | undefined {
  const cause = causeOf(error) as { name?: unknown; statusCode?: unknown } | undefined;
  // `generateText` passes on the gateway's error for a refused key without its status.
  const refused = cause?.name === "GatewayAuthenticationError" ? 401 : undefined;
  const status = cause?.statusCode ?? refused;
  return typeof status === "number" ? status : undefined;
}

/** What went wrong, without the message, which can quote the text. */
export function kindOf(error: unknown): string {
  const cause = causeOf(error);
  const name = cause instanceof Error ? cause.name : "unknown error";
  const status = statusOf(error);
  return status === undefined ? name : `${name}, status ${status}`;
}

/**
 * What a step of a long run did and what failed in it. The step counts what it did in `did`, reports
 * each failure, and leaves out what it may no longer try.
 */
export class Progress {
  did = 0;
  /** Failures that another try may put right. */
  again = 0;
  readonly #most: number;
  readonly #failed = new Map<string, { times: number; kind: string }>();
  /** Once it is aborted, a step begins nothing new, and finishes and saves what it has begun. */
  readonly ending: AbortSignal | undefined;

  /** `most` is how many times each thing is tried. */
  constructor(most = 1, ending?: AbortSignal) {
    this.#most = most;
    this.ending = ending;
  }

  may(id: string): boolean {
    return (this.#failed.get(id)?.times ?? 0) < this.#most;
  }

  fail(id: string, kind: string) {
    const times = kind === "RequestRefused" ? this.#most : (this.#failed.get(id)?.times ?? 0) + 1;
    this.#failed.set(id, { times, kind });
    if (times < this.#most) this.again++;
  }

  /** Counts it as failed, and does not try it again in this run. */
  giveUp(id: string, kind: string) {
    this.#failed.set(id, { times: this.#most, kind });
  }

  /** How many things were given up, by the last kind of failure. */
  givenUp(): Record<string, number> {
    const kinds: Record<string, number> = {};
    for (const [id, { kind }] of this.#failed)
      if (!this.may(id)) kinds[kind] = (kinds[kind] ?? 0) + 1;
    return kinds;
  }
}

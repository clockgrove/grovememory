/** Saves in the record what `src/logs.ts` reads in session logs. The record redacts it. */
import { forEach } from "./workers.ts";
import { createHash } from "node:crypto";
import { kindOf, Progress, stopsAll } from "./failure.ts";
import { copiedInto, filesOf, find, type LogOptions, type NewMessage, wholeFiles } from "./logs.ts";
import { REWOUND } from "./readings.ts";
import type { MemoryRecord } from "./record.ts";

/** Saves which sessions in the folders are copies, and of what. */
export async function saveCopies(
  record: MemoryRecord,
  folders: string[],
  options: Pick<LogOptions, "since"> = {},
): Promise<void> {
  for (const path of await filesOf(folders)) await saveCopy(record, path, options);
}

/**
 * Saves of what the session of a log is a copy, if it is one. For a log that is still being written,
 * `growing` leaves it while the session has no rows of its own: until when the two are one is not
 * known yet, and an item is written only once. False when it was left. One that has nothing in common
 * with its original from `since` on is not saved: no message that is taken needs it.
 */
export async function saveCopy(
  record: MemoryRecord,
  path: string,
  { growing = false, since = "" }: { growing?: boolean } & Pick<LogOptions, "since"> = {},
): Promise<boolean> {
  const { copy, own } = await copiedInto(path);
  if (growing && !own) return false;
  if (copy && copy.until < since) return true;
  const id = copy && `copy-${createHash("sha256").update(copy.session).digest("hex").slice(0, 32)}`;
  if (id && !(await record.get(id)))
    await record.add({ id, kind: "copy", saidAt: copy.until, ...copy, text: "" });
  return true;
}

export interface SaveOptions {
  /** How many messages are redacted and saved at once. */
  atOnce?: number;
  progress?: Progress;
  saved?: ((id: string) => void) | undefined;
}

export interface Saved {
  added: number;
  /** Messages that are not in the record, which the next run tries again. */
  waiting: number;
  /** How many wait for each kind of failure. No message or error is quoted. */
  failures: Record<string, number>;
}

/**
 * Saves what the record does not have yet, many messages at once. One that fails waits for the next
 * run and holds up no other. One already there is not redacted again, so a run that stopped goes on
 * where it was.
 *
 * Throws at a failure that every message would meet: a `SetupError`, a disk that cannot be used or
 * logs that cannot be read.
 */
export async function saveMessages(
  record: MemoryRecord,
  messages: AsyncIterator<NewMessage> | Iterator<NewMessage>,
  { atOnce = 8, progress = new Progress(), saved }: SaveOptions = {},
): Promise<Saved> {
  const result: Saved = { added: 0, waiting: 0, failures: {} };
  await forEach(
    messages,
    atOnce,
    async (message) => {
      if (!progress.may(message.id)) return;
      try {
        if (!(await record.get(message.id)) && (await record.add(message))) {
          result.added++;
          progress.did++;
        }
        saved?.(message.id);
      } catch (error) {
        if (stopsAll(error)) throw error;
        const kind = kindOf(error);
        progress.fail(message.id, kind);
        result.waiting++;
        result.failures[kind] = (result.failures[kind] ?? 0) + 1;
      }
    },
    progress.ending,
  );
  return result;
}

/** An earlier scan may already have read the old branch. The empty reading
 * also takes precedence over a model call finishing after the rewind. */
export async function saveRewind(record: MemoryRecord, message: string, saidAt: string) {
  const id = "rewind-" + createHash("sha256").update(message).digest("hex");
  // Mark it before queuing even a first-scan source for its permission check.
  if (await record.knows(id)) return;
  await record.add({ id, kind: "reading", by: REWOUND, message, saidAt, text: "", decisions: [] });
}

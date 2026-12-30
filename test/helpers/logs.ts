/** Folders of logs read whole, for the tests of what `src/logs.ts` takes and leaves out. */
import { find, type LogOptions, type Way, wholeFiles } from "../../src/logs.ts";
import type { MemoryRecord } from "../../src/record.ts";
import { type Saved, type SaveOptions, saveCopies, saveMessages } from "../../src/save-logs.ts";

/** `saveCopies`, and `saveMessages` for every message in the folders. */
export async function saveLogs(
  record: MemoryRecord,
  folders: string[],
  { atOnce, ...options }: Pick<SaveOptions, "atOnce"> & LogOptions = {},
): Promise<Saved> {
  await saveCopies(record, folders, options);
  return saveMessages(
    record,
    (async function* () {
      for await (const { message } of find(await wholeFiles(folders), options, () => {}))
        yield message;
    })(),
    { atOnce },
  );
}

export interface LogCounts {
  messages: number;
  /** By UTC month, then by the way they were given. */
  months: Record<string, Partial<Record<Way, number>>>;
  withProject: number;
  withAnswering: number;
  cut: number;
  terminal: number;
  /** Rows and copies that are not among the messages, by why. */
  leftOut: Record<string, number>;
}

/** What a run would read, in numbers alone: no text, no name and no path. */
export async function countLogs(folders: string[], options: LogOptions = {}): Promise<LogCounts> {
  const leftOut: LogCounts["leftOut"] = {};
  const counts: LogCounts = {
    messages: 0,
    months: {},
    withProject: 0,
    withAnswering: 0,
    cut: 0,
    terminal: 0,
    leftOut,
  };
  const count = (what: string) => {
    leftOut[what] = (leftOut[what] ?? 0) + 1;
  };
  for await (const { message, way, terminal } of find(await wholeFiles(folders), options, count)) {
    const month = (counts.months[message.saidAt.slice(0, 7)] ??= {});
    month[way] = (month[way] ?? 0) + 1;
    counts.messages++;
    if (message.project) counts.withProject++;
    if (message.answering) counts.withAnswering++;
    if (message.pointer) counts.cut++;
    if (terminal) counts.terminal++;
  }
  return counts;
}

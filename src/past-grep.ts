import { SessionError } from "./failure.ts";
import { availableParallelism } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Worker, parentPort, workerData } from "node:worker_threads";

export interface Filter {
  where: string;
  values: (string | number)[];
  timed: boolean;
  // One covering index range, without residual predicates, for ranked search.
  range?:
    | { index: "byTime"; from: string; to: string; before: number }
    | {
        index: "bySession" | "byProject";
        where: string;
        values: (string | number)[];
      };
}
interface Job extends Filter {
  file: string;
  pattern: string;
  flags: string;
  hidden: Set<string>;
  low: number;
  high: number;
  take: number;
}
interface Position {
  field: "body" | "name" | "result";
  index: number;
  length: number;
}
interface Hit extends Position {
  at: string;
  rowid: number;
  id: string;
}
interface Matches {
  count: number;
  hits: Hit[];
}

function firstMatch(regex: RegExp, row: Record<string, unknown>): Position | undefined {
  for (const field of ["body", "name", "result"] as const) {
    const value = row[field];
    if (typeof value !== "string") continue;
    const match = regex.exec(value);
    if (match) return { field, index: match.index, length: match[0].length };
  }
}

function oldest(a: Hit, b: Hit) {
  return a.at === b.at ? a.rowid - b.rowid : a.at < b.at ? -1 : 1;
}

function scan(
  db: DatabaseSync,
  { where, values, timed, pattern, flags, hidden, low, high, take }: Job,
): Matches {
  const regex = new RegExp(pattern, flags);

  const result: Matches = { count: 0, hits: [] };
  // Unary + keeps the row partition from displacing the time index.
  const rows = db.prepare(`SELECT rowid,id,at,name,body,result FROM entries
    WHERE ${where} AND ${timed ? "+" : ""}rowid BETWEEN ? AND ?`);
  for (const row of rows.iterate(...values, low, high)) {
    if (hidden.has(String(row.id))) continue;
    const position = firstMatch(regex, row);
    if (!position) continue;
    // Keep keys and positions for the newest hits. Ordering the full rows in SQLite would
    // sort every tool body and result in memory before testing the expression.
    result.count++;
    result.hits.push({
      ...position,
      at: String(row.at),
      rowid: Number(row.rowid),
      id: String(row.id),
    });
    if (result.hits.length >= Math.max(1024, 2 * take)) {
      result.hits = result.hits.sort(oldest).slice(-take);
    }
  }
  result.hits = result.hits.sort(oldest).slice(-take);
  return result;
}

if (parentPort && workerData?.pastGrep) {
  const port = parentPort;
  port.postMessage("loaded");
  port.once("message", (job: Job) => {
    const db = new DatabaseSync(workerData.file, { readOnly: true, timeout: 0 });
    try {
      db.exec("PRAGMA temp_store=MEMORY; BEGIN");
      db.prepare("SELECT 1 FROM sessions LIMIT 1").get();
    } catch (error) {
      db.close();
      if ((error as { errcode?: number }).errcode !== 5) throw error;
      port.postMessage("busy");
      return;
    }
    port.postMessage("ready");
    port.once("message", () => {
      try {
        port.postMessage(scan(db, job));
      } finally {
        db.close();
      }
    });
  });
}

export const historyChanged = Symbol("history changed");
const version = (db: DatabaseSync) => db.prepare("PRAGMA data_version").get()!.data_version;

export class GrepWorkers {
  readonly workers: Worker[] = [];

  async [Symbol.asyncDispose]() {
    await Promise.all(this.workers.splice(0).map((worker) => worker.terminate()));
  }
}

/** Never evaluate the expression on the server thread, even for one row. */
export async function grep(
  db: DatabaseSync,
  pool: GrepWorkers,
  options: Omit<Job, "low" | "high">,
  timeoutMs = 10000,
) {
  const { where, values, take } = options;
  const bounds = db
    .prepare(`SELECT min(rowid) lo,max(rowid) hi,count(*) n FROM entries WHERE ${where}`)
    .get(...values)!;
  const { workers } = pool;
  const threads =
    workers.length ||
    Math.min(4, availableParallelism(), Math.max(1, Math.ceil(Number(bounds.n) / 25000)));
  const width = Math.ceil((Number(bounds.hi) - Number(bounds.lo) + 1) / threads);
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(
    () =>
      timeout.reject(
        new SessionError(
          "Regular expression took too long. Narrow the time range or simplify the pattern.",
        ),
      ),
    timeoutMs,
  );
  let reuse = false;
  try {
    // Startup can take longer than the interval between history commits.
    // Let the writer through, then replan with the already loaded workers
    // if anything changed. No worker has a job or read lock at that point.
    const planned = version(db);
    db.exec("COMMIT");
    async function exchange<T>(send?: (worker: Worker, i: number) => void) {
      const parts = workers.map(
        (worker, i) =>
          new Promise<T>((resolve, reject) => {
            worker.once("message", resolve);
            worker.once("error", reject);
            worker.once("exit", () =>
              reject(new SessionError("Regular expression search stopped.")),
            );
            send?.(worker, i);
          }),
      );
      return Promise.race([Promise.all(parts), timeout.promise]);
    }
    if (!workers.length) {
      for (let i = 0; i < threads; i++) {
        workers.push(
          new Worker(import.meta.filename, {
            workerData: { file: options.file, pastGrep: true },
          }),
        );
      }
      await exchange();
    }
    if (version(db) !== planned) {
      reuse = true;
      throw historyChanged;
    }
    // A pending DELETE-journal commit blocks new readers. Never wait for
    // it while another reader in the group could be holding a shared lock.
    const opened = await exchange<string>((worker, i) => {
      const low = Number(bounds.lo) + i * width;
      worker.postMessage({ ...options, low, high: low + width - 1 });
    });
    if (opened.includes("busy")) throw historyChanged;
    db.exec("PRAGMA busy_timeout=0; BEGIN");
    try {
      db.prepare("SELECT 1 FROM sessions LIMIT 1").get();
      if (version(db) !== planned) throw historyChanged;
    } catch (error) {
      if ((error as { errcode?: number }).errcode === 5) throw historyChanged;
      throw error;
    }
    const results = await exchange<Matches>((worker) => worker.postMessage("scan"));
    const hits = results.flatMap((part) => part.hits);
    hits.sort(oldest);
    return {
      hits: hits.slice(-take),
      count: results.reduce((n, p) => n + p.count, 0),
    };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // V8 includes the entire input before its syntax diagnosis.
    const prefix = `Invalid regular expression: /${options.pattern}/${options.flags}: `;
    const detail = error.message.startsWith(prefix)
      ? ": " + error.message.slice(prefix.length)
      : ".";
    throw new SessionError(error.message, "Invalid regular expression" + detail);
  } finally {
    clearTimeout(timer);
    if (!reuse) await pool[Symbol.asyncDispose]();
  }
}

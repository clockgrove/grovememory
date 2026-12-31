import { availableParallelism } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Worker, parentPort, workerData } from "node:worker_threads";

export interface Filter {
  where: string;
  values: (string | number)[];
  timed: boolean;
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
  port.once("message", () => {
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
        port.postMessage(scan(db, workerData));
      } finally {
        db.close();
      }
    });
  });
}

export const historyChanged = Symbol("history changed");
const version = (db: DatabaseSync) => db.prepare("PRAGMA data_version").get()!.data_version;

/** Never evaluate the expression on the server thread, even for one row. */
export async function grep(
  db: DatabaseSync,
  options: Omit<Job, "low" | "high">,
  timeoutMs = 10000,
) {
  const { where, values, take } = options;
  const bounds = db
    .prepare(`SELECT min(rowid) lo,max(rowid) hi,count(*) n FROM entries WHERE ${where}`)
    .get(...values)!;
  const threads = Math.min(
    4,
    availableParallelism(),
    Math.max(1, Math.ceil(Number(bounds.n) / 25000)),
  );
  const width = Math.ceil((Number(bounds.hi) - Number(bounds.lo) + 1) / threads);
  const workers: Worker[] = [];
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(
    () =>
      timeout.reject(
        new Error(
          "Regular expression took too long. Narrow the time range or simplify the pattern.",
        ),
      ),
    timeoutMs,
  );
  try {
    // A waiting DELETE-journal commit blocks new readers. Release the planning
    // snapshot, then verify that all readers pinned that same version before
    // letting any of them run the pattern. Never wait behind a pending writer
    // while another member of the group holds its read lock.
    for (let i = 0; i < threads; i++) {
      const low = Number(bounds.lo) + i * width;
      const worker = new Worker(import.meta.filename, {
        workerData: { ...options, pastGrep: true, low, high: low + width - 1 },
      });
      workers.push(worker);
    }
    async function exchange<T>(command?: string) {
      const parts = workers.map(
        (worker) =>
          new Promise<T>((resolve, reject) => {
            worker.once("message", resolve);
            worker.once("error", reject);
            worker.once("exit", () => reject(new Error("Regular expression search stopped.")));
            if (command) worker.postMessage(command);
          }),
      );
      return Promise.race([Promise.all(parts), timeout.promise]);
    }
    await exchange();
    const planned = version(db);
    db.exec("COMMIT");
    if ((await exchange<string>("open")).includes("busy")) throw historyChanged;
    db.exec("PRAGMA busy_timeout=0; BEGIN");
    try {
      db.prepare("SELECT 1 FROM sessions LIMIT 1").get();
      if (version(db) !== planned) throw historyChanged;
    } catch (error) {
      if ((error as { errcode?: number }).errcode === 5) throw historyChanged;
      throw error;
    }
    const results = await exchange<Matches>("scan");
    const hits = results.flatMap((part) => part.hits);
    hits.sort(oldest);
    return {
      hits: hits.slice(-take),
      count: results.reduce((n, p) => n + p.count, 0),
    };
  } finally {
    clearTimeout(timer);
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

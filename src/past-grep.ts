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
  omitted: boolean;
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

function scan({
  file,
  where,
  values,
  timed,
  pattern,
  flags,
  hidden,
  low,
  high,
  take,
}: Job): Matches {
  const regex = new RegExp(pattern, flags);
  using db = new DatabaseSync(file, { readOnly: true, timeout: 3000 });
  db.exec("PRAGMA temp_store=MEMORY");
  const result: Matches = { count: 0, hits: [], omitted: false };
  // Unary + keeps the row partition from displacing the time index.
  const rows = db.prepare(`SELECT rowid,id,at,name,body,result FROM entries
    WHERE ${where} AND ${timed ? "+" : ""}rowid BETWEEN ? AND ?`);
  for (const row of rows.iterate(...values, low, high)) {
    const position = firstMatch(regex, row);
    if (!position) continue;
    if (hidden.has(String(row.id))) {
      result.omitted = true;
      continue;
    }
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

if (parentPort && workerData?.pastGrep) parentPort.postMessage(scan(workerData));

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
    const parts = Array.from({ length: threads }, (_, i) => {
      const low = Number(bounds.lo) + i * width;
      const worker = new Worker(import.meta.filename, {
        workerData: { ...options, pastGrep: true, low, high: low + width - 1 },
      });
      workers.push(worker);
      return new Promise<Matches>((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", () => reject(new Error("Regular expression search stopped.")));
      });
    });
    const results = await Promise.race([Promise.all(parts), timeout.promise]);
    const hits = results.flatMap((part) => part.hits);
    hits.sort(oldest);
    return {
      hits: hits.slice(-take),
      count: results.reduce((n, p) => n + p.count, 0),
      omitted: results.some((p) => p.omitted),
    };
  } finally {
    clearTimeout(timer);
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

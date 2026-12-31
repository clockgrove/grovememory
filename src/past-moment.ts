import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { Filter } from "./past-grep.ts";

type Row = Record<string, SQLOutputValue>;

export function snapshot(
  db: DatabaseSync,
  at: string,
  { where, values }: Filter,
  hidden: Pick<ReadonlySet<string>, "has">,
) {
  let omitted = false;
  function visible(row: Row) {
    if (!hidden.has(String(row.id))) return true;
    omitted = true;
    return false;
  }

  const finished =
    db.prepare(`SELECT rowid,id,at FROM entries WHERE ${where} AND at<=? AND rowid IN (
    SELECT n FROM items INDEXED BY byEnd WHERE kind='run' AND durationMs IS NOT NULL
      AND round(unixepoch(at,'subsec')*1000)+durationMs>?)`);
  // A session that was killed leaves its last call without a result for good. Such a call counts
  // only in the sessions that wrote last before the moment.
  const unfinished = db.prepare(`SELECT rowid,id,at FROM entries WHERE ${where} AND rowid IN (
    SELECT n FROM items c INDEXED BY unfinished
    WHERE c.s=? AND c.kind='run' AND c.durationMs IS NULL AND c.at<=?
      AND NOT EXISTS (SELECT 1 FROM items later WHERE later.s=c.s
        AND (later.at,later.n)>(c.at,c.n) AND later.at<=? AND later.kind<>'run'))`);
  const entry = db.prepare("SELECT * FROM entries WHERE rowid=?");
  const read = (row: Row) => entry.get(Number(row.rowid))!;
  // Rank sessions on metadata alone, before reading any of their passages.
  const recent = db.prepare(`SELECT rowid,id,at FROM entries WHERE ${where}
    AND sessionKey=? AND harness=? AND at<=? ORDER BY at DESC,rowid DESC`);
  const typed = db.prepare("SELECT 1 FROM items WHERE s=? AND kind='typed' AND at<=? LIMIT 1");
  const next = db.prepare(`SELECT at,id,rowid FROM entries WHERE ${where}
    AND sessionKey=? AND harness=? AND at>? ORDER BY at,rowid`);
  const candidates = [];
  for (const { n, key, harness } of db.prepare("SELECT n,key,harness FROM sessions").iterate()) {
    const pair = [String(key), String(harness)];
    const rows = [];
    for (const row of recent.iterate(...values, ...pair, at)) {
      if (visible(row)) rows.push(row);
      if (rows.length === 5) break;
    }
    if (rows.length) candidates.push({ pair, rows, n: Number(n) });
  }
  candidates.sort(
    (a, b) =>
      String(b.rows[0]!.at).localeCompare(String(a.rows[0]!.at)) ||
      Number(b.rows[0]!.rowid) - Number(a.rows[0]!.rowid),
  );
  const latest = candidates.slice(0, 8).map(({ pair, rows, n }) => ({
    n,
    pair,
    rows,
    human: !!typed.get(n, at),
  }));
  latest.sort((a, b) => Number(b.human) - Number(a.human));
  const running = [
    ...finished.all(...values, at, Date.parse(at)),
    ...latest.flatMap(({ n }) => unfinished.all(...values, n, at, at)),
  ]
    .sort((a, b) => String(a.at).localeCompare(String(b.at)) || Number(a.rowid) - Number(b.rowid))
    .filter(visible)
    .map(read);
  const sessions = latest.map(({ pair, rows }) => {
    const following = next.get(...values, ...pair, at);
    const showNext = following && visible(following);
    return {
      earlier: rows[4]?.rowid,
      rows: rows.slice(0, 4).reverse().map(read),
      later: showNext ? following.rowid : undefined,
      hiddenNext: following && !showNext,
      next: showNext ? String(following.at) : undefined,
    };
  });
  return { running, sessions, omitted, more: candidates.length > 8 };
}

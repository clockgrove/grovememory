import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { Filter } from "./past-grep.ts";
import type { PastArgs } from "./past-tools.ts";

// FTS5 stores column token counts as SQLite varints. The averages record
// (words_data row 1) prefixes the same counts with the number of documents.
function counter(bytes: Uint8Array) {
  let offset = 0;
  return (columns: number) => {
    let total = 0;
    while (columns--) {
      let value = 0;
      for (;;) {
        const byte = bytes[offset++];
        if (byte === undefined) throw new Error("Incomplete FTS5 document size");
        value = value * 128 + (byte & 127);
        if (byte < 128) break;
      }
      total += value;
    }
    return total;
  };
}

// node:sqlite cannot call FTS5's xColumnSize or xColumnTotalSize. Check
// the engine's encoding with zero and multi-byte counts before using the
// shortcuts described in sqlite.org/fts5.html#the_fts_index_file_format.
function knownEncoding() {
  // FTS5 writes corpus totals at commit. Probe outside the history transaction.
  using db = new DatabaseSync(":memory:");
  db.exec("CREATE VIRTUAL TABLE temp.probe USING fts5(a,b,c,d,tokenize='porter unicode61')");
  try {
    db.prepare("INSERT INTO probe VALUES (?, 'two words',NULL,'last'),('a',NULL,'b c',NULL)").run(
      "z ".repeat(130),
    );
    return !!db
      .prepare(`SELECT 1 FROM probe_data a,probe_docsize d
      WHERE a.id=1 AND a.block=x'028103020201' AND d.id=1 AND d.sz=x'8102020001'`)
      .get();
  } catch {
    return false;
  }
}

function sizes(db: DatabaseSync) {
  if (
    !knownEncoding() ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='words_docsize'").get()
  ) {
    // Public interface for other layouts. Include documents with no postings.
    db.exec(`CREATE TEMP TABLE lengths(id INTEGER PRIMARY KEY, size INTEGER);
      INSERT INTO lengths SELECT doc,count(*) FROM postings GROUP BY doc`);
    const totals = db
      .prepare("SELECT (SELECT count(*) FROM items) AS docs,total(size) AS n FROM lengths")
      .get()!;
    return {
      docs: Number(totals.docs),
      length: Number(totals.n),
      packed: false,
      drop: "DROP TABLE temp.lengths",
    };
  }
  db.function("tokenCount", (sz) => counter(sz as Uint8Array)(4));
  db.exec("CREATE TEMP VIEW lengths AS SELECT id, tokenCount(sz) AS size FROM words_docsize");
  const totals = db.prepare("SELECT block FROM words_data WHERE id=1").get()!.block as Uint8Array;
  const read = counter(totals);
  return {
    // Before the first insert FTS5 stores an empty averages record.
    docs: totals.length ? read(1) : 0,
    length: totals.length ? read(4) : 0,
    packed: true,
    drop: "DROP VIEW temp.lengths",
  };
}

/** FTS5's default BM25 over only visible documents. Normally visit postings for
 * query terms and lengths for omitted rows and hits, never retokenize history. */
export function visibleRanks(
  db: DatabaseSync,
  hidden: Set<string>,
  terms: string[],
  { where, values }: Pick<Filter, "where" | "values">,
  args: PastArgs,
) {
  db.exec("CREATE VIRTUAL TABLE temp.postings USING fts5vocab(main,words,instance)");
  const stats = sizes(db);
  let { docs, length } = stats;
  const omitted = new Set<number>();
  for (const row of db
    .prepare(`SELECT i.n,d.size FROM json_each(?) j JOIN items i ON i.id=j.value
    LEFT JOIN lengths d ON d.id=i.n`)
    .iterate(JSON.stringify([...hidden]))) {
    omitted.add(Number(row.n));
    length -= Number(row.size);
  }
  docs -= omitted.size;
  if (!docs || !length) {
    db.exec(stats.drop + "; DROP TABLE temp.postings");
    return new Map<string, Iterable<Row>>();
  }
  const average = length / docs;
  db.exec(`CREATE VIRTUAL TABLE temp.searchTerms USING fts5(term,tokenize='porter unicode61');
    CREATE VIRTUAL TABLE temp.stems USING fts5vocab(temp,searchTerms,instance)`);
  db.prepare("INSERT INTO searchTerms(term) SELECT value FROM json_each(?)").run(
    JSON.stringify(terms),
  );
  // Read term frequencies from the same tokenizer as MATCH. Keep the
  // window out of document frequency, just as FTS5 does for filtered queries.
  // Transfer whole numeric columns, not a JSON tuple per hit. In the
  // standard layout every size record contains exactly four varints.
  const { packed } = stats;
  const occurrences = (matches: string) =>
    db.prepare(`SELECT json_group_array(doc) AS ids, json_group_array(freq) AS frequencies,
    ${packed ? "CAST(group_concat(sz,'') AS BLOB)" : "json_group_array(size)"} AS sizes
    FROM (${matches}) p CROSS JOIN ${packed ? "words_docsize" : "lengths"} d ON d.id=p.doc`);
  const single = occurrences("SELECT doc,count(*) AS freq FROM postings WHERE term=? GROUP BY doc");
  // A quoted word can contain several adjacent Unicode61 tokens. Positions
  // must line up in the same column for FTS5 to count one phrase occurrence.
  const phrase = occurrences(`SELECT doc,count(*) AS freq FROM (
    SELECT p.doc FROM stems s CROSS JOIN postings p ON p.term=s.term
    WHERE s.doc=? GROUP BY p.doc,p.col,p.offset-s.offset HAVING count(*)=?
    ) GROUP BY doc`);
  // Row numbers can have large holes after deletions. Keep scores dense.
  const slots = new Map<number, number>();
  const ids: number[] = [];
  const scores: number[] = [];
  for (const { term, doc, n } of db
    .prepare("SELECT doc,min(term) AS term,count(*) AS n FROM stems GROUP BY doc ORDER BY doc")
    .iterate()) {
    const matches = n === 1 ? single.get(term!) : phrase.get(doc!, n!);
    const documents = JSON.parse(String(matches!.ids)) as number[];
    const frequencies = JSON.parse(String(matches!.frequencies)) as number[];
    const read = packed && documents.length ? counter(matches!.sizes as Uint8Array) : undefined;
    const lengths: number[] = packed ? [] : JSON.parse(String(matches!.sizes));
    let matching = 0;
    for (const id of documents) if (!omitted.has(id)) matching++;
    const idf = Math.log((docs - matching + 0.5) / (matching + 0.5));
    const weight = idf <= 0 ? 1e-6 : idf;
    for (let i = 0; i < documents.length; i++) {
      const size = read ? read(4) : lengths[i]!;
      const id = documents[i]!;
      if (omitted.has(id)) continue;
      let slot = slots.get(id);
      if (slot === undefined) {
        slot = ids.length;
        slots.set(id, slot);
        ids.push(id);
        scores.push(0);
      }
      const freq = frequencies[i]!;
      const scale = 1.2 * (0.25 + (0.75 * size) / average);
      scores[slot] = scores[slot]! - weight * ((freq * 2.2) / (freq + scale));
    }
  }
  db.exec(
    stats.drop + "; DROP TABLE temp.postings; DROP TABLE temp.stems; DROP TABLE temp.searchTerms",
  );
  return rankedGroups(db, { where, values }, stats.docs, ids, slots, scores, args);
}

type Row = Record<string, SQLOutputValue>;

// The partial indexes partition typed and run ids without loading items.
// All other entries are said or message. Use one byte per matching slot.
function partition(db: DatabaseSync, slots: Map<number, number>, kinds: Uint8Array) {
  function mark(query: string, kind: number) {
    const row = db
      .prepare("SELECT json_group_array(n) AS ids FROM items INDEXED BY " + query)
      .get()!;
    for (const id of JSON.parse(String(row.ids)) as number[]) {
      const slot = slots.get(id);
      if (slot !== undefined && kinds[slot] === 0) kinds[slot] = kind;
    }
  }
  mark("typed WHERE kind='typed'", 1);
  mark("unfinished WHERE kind='run' AND durationMs IS NULL", 2);
  mark("byEnd WHERE kind='run' AND durationMs IS NOT NULL", 2);
}

function rankedGroups(
  db: DatabaseSync,
  { where, values }: Pick<Filter, "where" | "values">,
  docs: number,
  ids: number[],
  slots: Map<number, number>,
  scores: number[],
  args: PastArgs,
) {
  const width = 64;
  // Selective limits can use bySession, byProject or byTime in one pass.
  // Keep scoring over the entire visible corpus. Bound the probe for broad
  // windows so an ordinary first page never requires the full history.
  let candidates = ids;
  if (
    ids.length > width &&
    (args.session !== undefined ||
      args.project !== undefined ||
      args.harness ||
      args.from ||
      args.to)
  ) {
    const limit = Math.min(ids.length, 8192);
    const eligible = db
      .prepare(`SELECT json_group_array(rowid) AS ids FROM
      (SELECT rowid FROM entries WHERE ${where} LIMIT ?)`)
      .get(...values, limit)!;
    const scope = JSON.parse(String(eligible.ids)) as number[];
    if (scope.length < limit) {
      candidates = scope.filter((id) => slots.has(id));
      // The indexed selection already applied the full filter.
      where = "1";
      values = [];
    }
  }
  const source = where === "1" ? "items" : "entries";
  const key = where === "1" ? "n" : "rowid";
  const rows = db.prepare(`SELECT e.${key} AS rowid,at,kind
    FROM json_each(?) j CROSS JOIN ${source} e ON e.${key}=j.value
    WHERE ${where} AND (kind!='run' OR completion IS NOT 'omit')`);
  const score = (id: number) => scores[slots.get(id)!]!;
  // For a tie covering a substantial part of history, seek through the
  // covering time index instead of fetching the entire tie to sort it.
  function* newest(value: number, remaining: number, kind: number) {
    const seek = db.prepare(`SELECT n,at FROM items INDEXED BY byTime
      WHERE (at,n)<(?,?) ORDER BY at DESC,n DESC LIMIT ?`);
    let at: SQLOutputValue = "~",
      n: SQLOutputValue = 0;
    while (remaining) {
      const block: Row[] = seek.all(at, n, width);
      if (!block.length) break;
      const batch: number[] = [];
      for (const row of block) {
        at = row.at!;
        n = row.n!;
        const slot = slots.get(Number(n));
        if (slot !== undefined && kinds[slot] === kind && scores[slot] === value) {
          batch.push(Number(n));
          remaining--;
        }
      }
      if (batch.length) yield batch;
    }
  }
  function* batches(order: Uint32Array, kind: number) {
    let start = 0;
    while (start < order.length) {
      const batch: number[] = [];
      while (start < order.length && batch.length < width) {
        const value = scores[order[start]!]!;
        let end = start + 1;
        while (end < order.length && scores[order[end]!] === value) end++;
        const count = end - start;
        if (count > width * 2 && count > docs / 32) {
          if (batch.length) break;
          yield* newest(value, count, kind);
          start = end;
          break;
        }
        while (start < end) batch.push(ids[order[start++]!]!);
      }
      if (batch.length) yield batch;
    }
  }

  function page(batch: number[]) {
    return rows
      .all(JSON.stringify(batch), ...values)
      .sort(
        (a, b) =>
          score(Number(a.rowid)) - score(Number(b.rowid)) ||
          (a.at === b.at
            ? Number(b.rowid) - Number(a.rowid)
            : String(a.at) > String(b.at)
              ? -1
              : 1),
      );
  }
  const hits = new Map<string, Iterable<Row>>();
  const kinds = new Uint8Array(ids.length);
  const skipped = 255;
  const order = new Uint32Array(candidates.length);
  if (candidates === ids) {
    for (let i = 0; i < ids.length; i++) order[i] = i;
  } else {
    kinds.fill(skipped);
    for (let i = 0; i < candidates.length; i++) {
      const slot = slots.get(candidates[i]!)!;
      kinds[slot] = 0;
      order[i] = slot;
    }
  }
  order.sort((a, b) => scores[a]! - scores[b]!);

  // Share pages while every requested kind makes progress. If one stalls,
  // split the unread suffix by index membership so it cannot drain the others.
  const names = ["said", "typed", "run"];
  const queues: Row[][] = names.map(() => []);
  const pages = batches(order, 0);
  let split = false;
  function* group(kind: number) {
    const queue = queues[kind]!;
    for (;;) {
      yield* queue;
      queue.length = 0;
      if (split) break;
      const next = pages.next();
      if (next.done) return;
      for (const row of page(next.value)) {
        const index = names.indexOf(row.kind === "message" ? "said" : String(row.kind));
        queues[index]?.push(row);
      }
      for (const id of next.value) kinds[slots.get(id)!] = skipped;
      if (!queue.length && order.length > width) {
        partition(db, slots, kinds);
        split = true;
      }
    }
    const remaining = order.filter((slot) => kinds[slot] === kind);
    for (const batch of batches(remaining, kind)) yield* page(batch);
  }
  for (const [index, kind] of names.entries()) hits.set(kind, group(index));
  return hits;
}

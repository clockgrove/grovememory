import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { Filter } from "./past-grep.ts";

// FTS5 stores column token counts as SQLite varints. The averages record
// (words_data row 1) prefixes the same counts with the number of documents.
function counts(bytes: Uint8Array) {
  let value = 0,
    total = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 127);
    if (byte < 128) {
      total += value;
      value = 0;
    }
  }
  return total;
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
    return { docs: Number(totals.docs), length: Number(totals.n), drop: "DROP TABLE temp.lengths" };
  }
  db.function("tokenCount", (sz) => counts(sz as Uint8Array));
  db.exec("CREATE TEMP VIEW lengths AS SELECT id, tokenCount(sz) AS size FROM words_docsize");
  const totals = db.prepare("SELECT block FROM words_data WHERE id=1").get()!.block as Uint8Array;
  let docs = 0,
    offset = 0;
  for (const byte of totals) {
    docs = docs * 128 + (byte & 127);
    offset++;
    if (byte < 128) break;
  }
  return { docs, length: counts(totals.subarray(offset)), drop: "DROP VIEW temp.lengths" };
}

/** FTS5's default BM25 over only visible documents. Normally visit postings for
 * query terms and lengths for omitted rows and hits, never retokenize history. */
export function visibleRanks(
  db: DatabaseSync,
  hidden: Set<string>,
  terms: string[],
  { where, values }: Pick<Filter, "where" | "values">,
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
  const hits = new Map<string, Record<string, SQLOutputValue>[]>();
  if (!docs || !length) {
    db.exec(stats.drop + "; DROP TABLE temp.postings");
    return hits;
  }
  const average = length / docs;
  db.exec(`CREATE VIRTUAL TABLE temp.searchTerms USING fts5(term,tokenize='porter unicode61');
    CREATE VIRTUAL TABLE temp.stems USING fts5vocab(temp,searchTerms,instance)`);
  db.prepare("INSERT INTO searchTerms(term) SELECT value FROM json_each(?)").run(
    JSON.stringify(terms),
  );
  // Read term frequencies from the same tokenizer as MATCH. Keep the
  // window out of document frequency, just as FTS5 does for filtered queries.
  const occurrences = (matches: string) =>
    db.prepare(`SELECT json_group_array(json_array(doc,freq,d.size)) AS pairs FROM
    (${matches}) p
    CROSS JOIN lengths d ON d.id=p.doc`);
  const single = occurrences("SELECT doc,count(*) AS freq FROM postings WHERE term=? GROUP BY doc");
  // A quoted word can contain several adjacent Unicode61 tokens. Positions
  // must line up in the same column for FTS5 to count one phrase occurrence.
  const phrase = occurrences(`SELECT doc,count(*) AS freq FROM (
    SELECT p.doc FROM stems s CROSS JOIN postings p ON p.term=s.term
    WHERE s.doc=? GROUP BY p.doc,p.col,p.offset-s.offset HAVING count(*)=?
    ) GROUP BY doc`);
  const scores = new Map<number, number>();
  for (const { term, doc, n } of db
    .prepare("SELECT doc,min(term) AS term,count(*) AS n FROM stems GROUP BY doc ORDER BY doc")
    .iterate()) {
    const matches = n === 1 ? single.get(term!) : phrase.get(doc!, n!);
    const pairs = JSON.parse(String(matches!.pairs)) as [number, number, number][];
    let matching = 0;
    for (const [id] of pairs) if (!omitted.has(id)) matching++;
    const idf = Math.log((docs - matching + 0.5) / (matching + 0.5));
    const weight = idf <= 0 ? 1e-6 : idf;
    for (const [id, freq, size] of pairs) {
      if (omitted.has(id)) continue;
      const scale = 1.2 * (0.25 + (0.75 * size) / average);
      scores.set(id, (scores.get(id) ?? 0) - weight * ((freq * 2.2) / (freq + scale)));
    }
  }
  db.exec(
    stats.drop + "; DROP TABLE temp.postings; DROP TABLE temp.stems; DROP TABLE temp.searchTerms",
  );
  const source = where === "1" ? "items" : "entries";
  const key = where === "1" ? "n" : "rowid";
  const rows = db.prepare(`SELECT json_group_array(json_array(e.${key},at,kind)) AS hits
    FROM json_each(?) j CROSS JOIN ${source} e ON e.${key}=j.value
    WHERE ${where} AND (kind!='run' OR completion IS NOT 'omit')`);
  const result = rows.get(JSON.stringify([...scores.keys()]), ...values)!;
  const ranked = JSON.parse(String(result.hits)) as [number, string, string][];
  ranked.sort(
    ([a, t], [b, u]) => scores.get(a)! - scores.get(b)! || (t === u ? b - a : t > u ? -1 : 1),
  );
  for (const [rowid, at, type] of ranked) {
    const kind = type === "message" ? "said" : type;
    let list = hits.get(kind);
    if (!list) {
      list = [];
      hits.set(kind, list);
    }
    list.push({ rowid, at });
  }
  return hits;
}

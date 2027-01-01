import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { passage as quotedPassage, quote, typedLabel } from "./past-quote.ts";
import type { Filter } from "./past-grep.ts";
import { visibleRanks } from "./past-rank.ts";
import type { PastArgs } from "./past-tools.ts";

type Row = Record<string, SQLOutputValue>;
export interface Context {
  hidden: Set<string>;
  privateTitles?: Pick<ReadonlySet<string>, "has">;
  marks: Pick<ReadonlyMap<string, readonly string[]>, "get">;
  local: (at: string) => string;
}
interface Parts {
  answer: string;
  text: string;
  follow: string;
}
function joined({ answer, text, follow }: Parts) {
  return [answer, text, follow].filter(Boolean).join("\n");
}
interface Passage {
  parts: Parts;
  row: Row;
  body: string;
  render: (max: number) => string;
}

const common = new Set(
  "a an and are as at be been by can could did do does for from had has have how i in is it its me my of on or our should that the their them there they this to was we were what when where which who why will with would you your".split(
    " ",
  ),
);
const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

export function candidates(db: DatabaseSync, args: PastArgs, filter: Filter, ctx: Context) {
  const { where, values } = filter;
  const query = tokens(args.query!);
  const terms = query.filter((word) => !common.has(word));
  const distinct = [...new Set(terms.length ? terms : query)];
  const match = distinct.map((word) => `"${word}"`).join(" OR ");
  function* visible(hits: Iterable<Row>) {
    for (const hit of hits) if (!ctx.hidden.has(String(hit.id))) yield hit;
  }
  let namedHits: Iterable<Row> | undefined;
  const groups = [];
  if (!args.kind || args.kind === "typed") {
    const phrase = " " + query.join(" ") + " ";
    const named = [];
    for (const session of db
      .prepare("SELECT n,key,title FROM sessions WHERE title IS NOT NULL")
      .iterate()) {
      if (ctx.privateTitles?.has(String(session.key))) continue;
      const title = tokens(String(session.title)).join(" ");
      if (title && phrase.includes(" " + title + " ")) named.push(Number(session.n));
    }
    if (named.length) {
      const hits = db
        .prepare(`SELECT rowid,id FROM entries WHERE ${where} AND kind='typed'
 AND rowid IN (SELECT n FROM items WHERE s IN (${named.join(",")}))
 ORDER BY at DESC,rowid DESC`)
        .iterate(...values);
      namedHits = visible(hits);
    }
  }
  // FTS5 rank depends on all document lengths and word frequencies, even
  // outside the requested window. Highlighting still uses the original index.
  const ranked =
    match && ctx.hidden.size ? visibleRanks(db, ctx.hidden, distinct, filter) : undefined;
  for (const [kind, label, condition, count, size] of [
    ["typed", "Person typed", "kind='typed'", 7, 1500],
    ["said", "Agents said", "kind IN ('said','message')", 9, 1000],
    ["run", "Agents ran", "kind='run' AND completion IS NOT 'omit'", 6, 1100],
  ] as const) {
    if (args.kind && args.kind !== kind) continue;
    const hits = ranked
      ? (ranked.get(kind) ?? [])
      : match
        ? db
            .prepare(`SELECT e.rowid,e.at
 FROM words JOIN entries e ON e.rowid=words.rowid
 WHERE words MATCH ? AND ${where} AND ${condition}
 ORDER BY rank,at DESC,e.rowid DESC`)
            .iterate(match, ...values)
        : [];
    groups.push({ label, hits, limit: args.kind ? 16 : count, size, typed: kind === "typed" });
  }

  return { namedHits, groups, match, distinct };
}

// Centre the window on the most distinct query words, breaking ties by frequency.
export function bestWindow(text: string, terms: Set<string>) {
  const width = 1200;
  if (text.length <= width) return text;
  const counts = new Map<string, number>();
  const hits: { word: string; start: number }[] = [];
  let start = 0;
  let best = 0;
  let left = 0;
  for (const hit of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const word = hit[0].toLowerCase();
    if (!terms.has(word) || hit[0].length > width) continue;
    const end = hit.index + hit[0].length;
    hits.push({ word, start: hit.index });
    counts.set(word, (counts.get(word) ?? 0) + 1);
    while (end - hits[left]!.start > width) {
      const previous = hits[left++]!.word;
      const n = counts.get(previous)! - 1;
      if (n) counts.set(previous, n);
      else counts.delete(previous);
    }
    if (left >= width) {
      hits.splice(0, left);
      left = 0;
    }
    const score = counts.size * width + hits.length - left;
    if (score > best) {
      best = score;
      start = Math.max(
        0,
        Math.min(text.length - width, Math.floor((hits[left]!.start + end - width) / 2)),
      );
    }
  }
  return text.slice(start, start + width);
}

export function* ordered<T>(groups: Iterable<T>[]) {
  let lists = groups.map((group) => group[Symbol.iterator]());
  try {
    while (lists.length) {
      const remaining = [];
      for (const list of lists) {
        const next = list.next();
        if (!next.done) {
          remaining.push(list);
          yield next.value;
        }
      }
      // Remove exhausted streams after the round.
      lists = remaining;
    }
  } finally {
    for (const list of lists) list.return?.();
  }
}

export function passages(db: DatabaseSync, match: string, ctx: Context) {
  // Count all entries in the window before looking for the first typed one.
  const reply = db.prepare(`SELECT * FROM (
 SELECT n AS rowid,id,at,kind,body FROM items
 WHERE s=(SELECT s FROM items WHERE n=?) AND (at,n)>(?,?)
 ORDER BY at,n LIMIT 30
 ) WHERE kind='typed' ORDER BY at,rowid LIMIT 1`);

  function startOf(text: string, size: number, index: number) {
    return Math.max(0, Math.min(text.length - size, index - Math.floor(size / 3)));
  }
  function cut(text: string, size: number, index = 0) {
    if (text.length <= size) return text;
    const start = startOf(text, size, index);
    return (
      (start ? "[…]" : "") +
      text.slice(start, start + size) +
      (start + size < text.length ? "[…]" : "")
    );
  }

  // Ranking needs only entry numbers. Highlight the selected entries with the
  // same tokenizer that matched their word forms.
  // FTS5 needs an integer rowid here. Node binds JS numbers as doubles.
  const highlight = db.prepare(`SELECT
    highlight(words,1,char(1),'') AS bodyHit,
    highlight(words,2,char(1),'') AS resultHit,
    highlight(words,3,char(1),'') AS answerHit
    FROM words WHERE words MATCH ? AND rowid=CAST(? AS INTEGER)`);

  function passage(row: Row, size: number, exchange = false) {
    const hits = match ? highlight.get(match, row.rowid!) : undefined;
    const typed = row.kind === "typed";
    const run = row.kind === "run";
    const next =
      !exchange && !typed && !run && !row.helper
        ? reply.get(row.rowid!, row.at!, row.rowid!)
        : undefined;
    let follow = "";
    let quotedFollow = "";
    if (next && !ctx.hidden.has(String(next.id))) {
      const heading = `Next typed #${next.rowid} ${ctx.local(String(next.at))}`;
      const marks = ctx.marks.get(String(next.id)) ?? [];
      const words = cut(String(next.body), 240);
      quotedFollow = [heading, ...marks.map((mark) => "  " + mark), quote(words)].join("\n");
      follow = [heading, ...marks.map((mark) => "  " + mark), words].join("\n");
    }
    const answering = exchange ? "" : String(row.answering ?? "");
    const prefix = answering
      ? `Answering${row.answeringAt ? " " + ctx.local(String(row.answeringAt)) : ""}: `
      : "";
    const answerHit = String(hits?.answerHit ?? "").indexOf("\u0001");
    const body = String(row.body);
    const status = run
      ? row.durationMs === null
        ? "No result recorded"
        : `${row.failed ? "Failed" : "Finished"} (${row.durationMs} ms) `
      : "";
    const output = run && row.durationMs !== null ? String(row.result ?? "") : "";
    const result = status + output;
    const text = [row.name, body, result].filter(Boolean).join("\n");
    const bodyHit = String(hits?.bodyHit ?? "").indexOf("\u0001");
    const resultHit = String(hits?.resultHit ?? "").indexOf("\u0001");
    const index =
      bodyHit >= 0
        ? (row.name ? String(row.name).length + 1 : 0) + bodyHit
        : resultHit >= 0
          ? text.length - String(row.result).length + resultHit
          : 0;
    const quoted = quotedPassage(
      "",
      "",
      [row.name, body].filter(Boolean).join("\n"),
      status,
      output,
    );
    function parts(max: number, tool = false) {
      const budget = Math.max(0, max - prefix.length - follow.length - 20);
      const answer = answering
        ? prefix +
          cut(
            answering,
            Math.min(450, Math.floor(budget / 3)),
            answerHit < 0 ? answering.length : answerHit,
          )
        : "";
      const room = Math.min(size, Math.max(0, max - answer.length - follow.length - 16));
      const tail =
        run && resultHit < 0 && text.length > room
          ? Math.min(Math.floor(room / 3), result.length)
          : 0;
      if (tool) {
        const width = room - tail;
        const start = startOf(text, width, index);
        return {
          answer: answer
            ? [prefix.trimEnd(), quote(answer.slice(prefix.length)), typedLabel].join("\n")
            : "",
          text:
            (start ? "[…]\n" : "") +
            quoted.render(start, start + width) +
            (start + width < text.length ? "[…]" : "") +
            (tail ? "\n" + quoted.render(text.length - tail) : ""),
          follow: quotedFollow,
        };
      }
      return {
        answer,
        text: cut(text, room - tail, index) + (tail ? text.slice(-tail) : ""),
        follow,
      };
    }
    const full = parts(Infinity);
    function preview() {
      const flatten = (value: string) => value.replace(/\r\n?|[\n\u2028\u2029]/g, " ");
      if (answerHit < 100) return prefix + flatten(cut(answering, 450));

      const before = Array.from(flatten(answering.slice(0, answerHit)));
      if (before.length < 100) return prefix + flatten(cut(answering, 450));
      // Include one extra character to discard any word crossing the boundary.
      const context = before
        .slice(-61)
        .join("")
        .replace(/^\S*\s*/, "");
      return prefix + "[…]" + cut(context + flatten(answering.slice(answerHit)), 450);
    }
    const previewParts = { ...full, answer: preview() };
    return {
      row,
      answerOnly: answerHit >= 0 && bodyHit < 0,
      parts: previewParts,
      body: joined(full),
      render: (max: number) => joined(parts(max, true)),
    };
  }

  return passage;
}

export function find(db: DatabaseSync, args: PastArgs, filter: Filter, ctx: Context) {
  const { namedHits, groups, match } = candidates(db, args, filter, ctx);
  const passage = passages(db, match, ctx);
  const get = db.prepare("SELECT * FROM entries WHERE rowid=?");
  const sections: { label: string; typed: boolean; rows: Passage[] }[] = [];
  function list(label: string, hits: Iterable<Row>, limit: number, size: number, typed: boolean) {
    const selected = new Map<string, Passage>();
    const compare = (a: Row, b: Row) =>
      String(a.at).localeCompare(String(b.at)) || Number(a.rowid) - Number(b.rowid);
    // Identical full texts tie on rank. A lower-ranked entry can still show
    // the same passage when only the text left out differs.
    // Inspect at most one extra page for those copies after the list fills.
    let remaining = limit;
    let oldestCut: Row | undefined;
    for (const hit of hits) {
      if (selected.size === limit) {
        if (!oldestCut || hit.at === undefined || remaining-- === 0) break;
        if (compare(hit, oldestCut) <= 0) continue;
      }
      const row = get.get(hit.rowid!)!;
      if (ctx.hidden.has(String(row.id))) continue;
      const entry = passage(row, size);
      const key = JSON.stringify([entry.body, typed && ctx.marks.get(String(row.id))]);
      const previous = selected.get(key);
      if (previous ? compare(row, previous.row) <= 0 : selected.size === limit) continue;
      selected.set(key, entry);
      if (entry.body.includes("[…]") && (!oldestCut || compare(row, oldestCut) < 0))
        oldestCut = row;
    }
    const rows = [...selected.values()];
    if (typed) rows.sort((a, b) => compare(a.row, b.row));
    sections.push({ label, typed, rows });
  }

  if (namedHits) list("Newest typed in matching sessions", namedHits, 12, 400, true);
  for (const { label, hits, limit, size, typed } of groups) list(label, hits, limit, size, typed);
  return sections;
}

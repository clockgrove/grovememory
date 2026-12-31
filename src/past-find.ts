import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { Filter } from "./past-grep.ts";
import type { PastArgs } from "./past-tools.ts";

type Row = Record<string, SQLOutputValue>;
interface Context {
  hidden: Set<string>;
  marks: ReadonlyMap<string, readonly string[]>;
  local: (at: string) => string;
  omit: () => void;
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
  parts: Parts & { answerMatched?: boolean };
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

export function find(db: DatabaseSync, args: PastArgs, { where, values }: Filter, ctx: Context) {
  const query = tokens(args.query!);
  const terms = query.filter((word) => !common.has(word));
  const match = [...new Set(terms.length ? terms : query)].map((word) => `"${word}"`).join(" OR ");
  const sections: { label: string; typed: boolean; rows: Passage[] }[] = [];
  // Count all entries in the window before looking for the first typed one.
  const reply = db.prepare(`SELECT * FROM (
 SELECT n AS rowid,id,at,kind,body FROM items
 WHERE s=(SELECT s FROM items WHERE n=?) AND (at,n)>(?,?)
 ORDER BY at,n LIMIT 30
 ) WHERE kind='typed' ORDER BY at,rowid LIMIT 1`);

  function cut(text: string, size: number, index = 0) {
    if (text.length <= size) return text;
    const start = Math.min(text.length - size, Math.max(0, index - Math.floor(size / 3)));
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
  const get = db.prepare("SELECT * FROM entries WHERE rowid=?");
  function passage(row: Row, size: number) {
    const hits = match ? highlight.get(match, row.rowid!) : undefined;
    const typed = row.kind === "typed";
    const run = row.kind === "run";
    const next =
      !typed && !run && !row.helper ? reply.get(row.rowid!, row.at!, row.rowid!) : undefined;
    let follow = "";
    if (next) {
      if (ctx.hidden.has(String(next.id))) ctx.omit();
      else
        follow = [
          `Next typed #${next.rowid} ${ctx.local(String(next.at))}`,
          ...(ctx.marks.get(String(next.id)) ?? []).map((mark) => "  " + mark),
          cut(String(next.body), 240),
        ].join("\n");
    }
    const answering = String(row.answering ?? "");
    const prefix = answering
      ? `Answering${row.answeringAt ? " " + ctx.local(String(row.answeringAt)) : ""}: `
      : "";
    const answerHit = String(hits?.answerHit ?? "").indexOf("\u0001");
    const body = String(row.body);
    const result = run
      ? row.durationMs === null
        ? "No result recorded"
        : `${row.failed ? "Failed" : "Finished"} (${row.durationMs} ms) ${row.result ?? ""}`
      : "";
    const text = [row.name, body, result].filter(Boolean).join("\n");
    const bodyHit = String(hits?.bodyHit ?? "").indexOf("\u0001");
    const resultHit = String(hits?.resultHit ?? "").indexOf("\u0001");
    const index =
      bodyHit >= 0
        ? (row.name ? String(row.name).length + 1 : 0) + bodyHit
        : resultHit >= 0
          ? text.length - String(row.result).length + resultHit
          : 0;
    function parts(max: number) {
      const budget = Math.max(0, max - prefix.length - follow.length - 12);
      const answer = answering
        ? prefix +
          cut(
            answering,
            Math.min(450, Math.floor(budget / 3)),
            answerHit < 0 ? answering.length : answerHit,
          )
        : "";
      const room = Math.min(size, Math.max(0, max - answer.length - follow.length - 8));
      const tail =
        run && resultHit < 0 && text.length > room
          ? Math.min(Math.floor(room / 3), result.length)
          : 0;
      return {
        answer,
        text: cut(text, room - tail, index) + (tail ? text.slice(-tail) : ""),
        follow,
      };
    }
    const full = parts(Infinity);
    // If little follows the match, let the browser fill the preview from
    // the bottom. A short follow-up line still leaves room for the question.
    const tail = answerHit < 0 ? "" : answering.slice(answerHit, answerHit + 61);
    const lines = tail.split("\n");
    const nearEnd =
      tail.length <= 60 &&
      (lines.length === 1 || (lines.length === 2 && lines.every((line) => line.length <= 30)));
    let preview: Passage["parts"] = full;
    if (answerHit >= 0 && !nearEnd) {
      // Leave about a phone line before the match, limiting hard breaks
      // so they cannot push it out of view.
      const before = answering.slice(Math.max(0, answerHit - 40), answerHit);
      let start = answerHit - before.length;
      if (answering.length <= 100 && answering.indexOf("\n") === answering.lastIndexOf("\n")) {
        start = 0;
      } else if (start > 0 || before.indexOf("\n") !== before.lastIndexOf("\n")) {
        // Keep a complete preceding line when it fits in that space.
        const lastBreak = before.lastIndexOf("\n");
        const previousBreak = before.slice(0, lastBreak).lastIndexOf("\n");
        if (lastBreak < 0) start += before.search(/\s/) + 1;
        else start += (previousBreak < 0 ? lastBreak : previousBreak) + 1;
      }
      preview = {
        ...full,
        answerMatched: true,
        answer: prefix + (start ? "[…]" : "") + cut(answering.slice(start), 450),
      };
    }
    return { row, parts: preview, body: joined(full), render: (max: number) => joined(parts(max)) };
  }

  function list(label: string, hits: Iterable<Row>, limit: number, size: number, typed: boolean) {
    const selected = new Map<string, Passage>();
    const compare = (a: Row, b: Row) =>
      String(a.at).localeCompare(String(b.at)) || Number(a.rowid) - Number(b.rowid);
    // Identical full texts tie on rank. A lower-ranked entry can still show
    // the same passage when only the omitted text differs.
    // Inspect at most one extra page for those copies after the list fills.
    let remaining = limit;
    let oldestCut: Row | undefined;
    for (const hit of hits) {
      if (selected.size === limit) {
        if (!oldestCut || hit.at === undefined || remaining-- === 0) break;
        if (compare(hit, oldestCut) <= 0) continue;
      }
      const row = get.get(hit.rowid!)!;
      if (ctx.hidden.has(String(row.id))) {
        ctx.omit();
        continue;
      }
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

  if (!args.kind || args.kind === "typed") {
    const phrase = " " + query.join(" ") + " ";
    const named = [];
    for (const session of db
      .prepare("SELECT n,title FROM sessions WHERE title IS NOT NULL")
      .iterate()) {
      const title = tokens(String(session.title)).join(" ");
      if (title && phrase.includes(" " + title + " ")) named.push(Number(session.n));
    }
    if (named.length) {
      const hits = db
        .prepare(`SELECT rowid FROM entries WHERE ${where} AND kind='typed'
 AND rowid IN (SELECT n FROM items WHERE s IN (${named.join(",")}))
 ORDER BY at DESC,rowid DESC`)
        .iterate(...values);
      list("Newest typed in matching sessions", hits, 12, 400, true);
    }
  }
  for (const [kind, label, condition, count, size] of [
    ["typed", "Person typed", "kind='typed'", 7, 1500],
    ["said", "Agents said", "kind IN ('said','message')", 9, 1000],
    ["run", "Agents ran", "kind='run' AND completion IS NOT 'omit'", 6, 1100],
  ] as const) {
    if (args.kind && args.kind !== kind) continue;
    const hits = match
      ? db
          .prepare(`SELECT e.rowid,e.at
 FROM words JOIN entries e ON e.rowid=words.rowid
 WHERE words MATCH ? AND ${where} AND ${condition}
 ORDER BY rank,at DESC,e.rowid DESC`)
          .iterate(match, ...values)
      : [];
    list(label, hits, args.kind ? 16 : count, size, kind === "typed");
  }
  return sections;
}

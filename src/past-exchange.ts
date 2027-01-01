import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { candidates, ordered, passages, type Context } from "./past-find.ts";
import type { Filter } from "./past-grep.ts";
import { quote } from "./past-quote.ts";
import type { PastArgs } from "./past-tools.ts";

type Row = Record<string, SQLOutputValue>;

// Keep hidden boundaries in the chronology. Only fetch their text after
// checking the time window and omit them without crossing to another turn.
function exchanges(db: DatabaseSync, window: Filter) {
  const session = "s=(SELECT s FROM items WHERE n=?)";
  const first = db.prepare(`SELECT n,at FROM items INDEXED BY typedInSession
    WHERE ${session} AND kind='typed' AND (at,n)<=(?,?)
    ORDER BY at DESC,n DESC LIMIT 1`);
  const next = db.prepare(`SELECT n,at FROM items INDEXED BY typedInSession
    WHERE ${session} AND kind='typed' AND (at,n)>(?,?)
    ORDER BY at,n LIMIT 1`);
  const last = db.prepare(`SELECT n FROM items INDEXED BY bySession
    WHERE ${session} AND (at,n)>(?,?) AND (at,n)<(?,?) AND kind='said' AND helper=''
    ORDER BY at DESC,n DESC LIMIT 1`);
  const get = db.prepare(`SELECT * FROM entries WHERE rowid=? AND ${window.where}`);
  return function exchange(row: Row) {
    const key = [row.rowid!, row.at!, row.rowid!];
    const opening = row.kind === "typed" ? { n: row.rowid!, at: row.at! } : first.get(...key);
    const following = next.get(...key);
    const reply = last.get(
      row.rowid!,
      opening?.at ?? "",
      opening?.n ?? 0,
      following?.at ?? "~",
      following?.n ?? 0,
    );
    function read(ref: Row | undefined) {
      if (ref && ref.n !== row.rowid) return get.get(ref.n!, ...window.values);
    }
    return [
      ["Opening typed", read(opening)],
      ["Last reply", read(reply)],
      ["Next typed", read(following)],
    ] as const;
  };
}

export function findAnswer(
  db: DatabaseSync,
  args: PastArgs,
  filter: Filter,
  window: Filter,
  ctx: Context,
  header: (row: Row) => string,
  notes: string[],
) {
  const choices = candidates(db, args, filter, ctx);
  const passage = passages(db, choices.match, ctx);
  const exchange = exchanges(db, window);
  const get = db.prepare("SELECT * FROM entries WHERE rowid=?");
  // The stored answering text may combine several statements. Quote the
  // matching source entry so it obeys the same time, visibility and identity
  // checks as every other passage.
  const answered = db.prepare(`SELECT * FROM entries WHERE rowid=(
    SELECT i.n FROM items i INDEXED BY bySession CROSS JOIN words ON words.rowid=i.n
    WHERE i.s=(SELECT s FROM items WHERE n=?) AND i.at BETWEEN ? AND ?
      AND i.kind='said' AND i.helper='' AND words MATCH ?
    ORDER BY i.at DESC,i.n DESC LIMIT 1) AND ${window.where}`);
  const seen = new Set<number>();
  const footer = "Narrow with kind, from and to. Use past_read with an entry number for more.";
  const lines = [...notes];
  let length = [...lines, footer].join("\n").length;
  for (const { hit, named } of ordered(choices)) {
    if (seen.has(Number(hit.rowid))) continue;
    const row = get.get(hit.rowid!)!;
    if (ctx.hidden.has(String(row.id))) continue;
    const block: string[] = [];
    if (!seen.size && named) block.push("Newest typed in matching sessions");
    function add(item: Row, label: string, text: string) {
      seen.add(Number(item.rowid));
      block.push(label + header(item), ...(ctx.marks.get(String(item.id)) ?? []), text);
    }
    const match = passage(row, 1200, true);
    add(row, "", match.render(Infinity));
    if (match.answerOnly && row.answeringAt) {
      const source = answered.get(
        row.rowid!,
        row.answeringStart ?? row.answeringAt,
        row.answeringAt,
        choices.match,
        ...window.values,
      );
      if (source && !seen.has(Number(source.rowid)) && !ctx.hidden.has(String(source.id)))
        add(source, "Answering ", passage(source, 450, true).render(Infinity));
    }
    for (const [label, item] of exchange(row)) {
      if (!item || seen.has(Number(item.rowid)) || ctx.hidden.has(String(item.id))) continue;
      const size = item.kind === "typed" ? 400 : 1200;
      const body = String(item.body);
      add(item, label + " ", quote(body.length > size ? body.slice(0, size) + "[…]" : body));
    }
    const result = block.join("\n");
    if (length + result.length + 1 >= 29000) break;
    lines.push(result);
    length += result.length + 1;
    if (length >= 20000) break;
  }
  if (lines.length === notes.length) lines.push("No entries.");
  return [...lines, footer].join("\n");
}

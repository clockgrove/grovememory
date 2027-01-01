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
      AND (i.kind='said' OR (i.kind='run' AND i.completion='dialog' AND i.at=?))
      AND i.helper='' AND words MATCH ?
    ORDER BY i.at DESC,i.n DESC LIMIT 1) AND ${window.where}`);
  const seen = new Set<number>();
  const footer = "Narrow with kind, from and to. Use past_read with an entry number for more.";
  const lines = [...notes];
  let length = [...lines, footer].join("\n").length;
  // An answered Claude dialog normally replaces its call in history. Its
  // numbered answers keep the redacted question, with the call's timestamp.
  const inWindow = db.prepare(`SELECT 1 FROM (SELECT ? AS at, ? AS rowid) WHERE ${window.where}`);
  const shown = new Set<string>();
  function candidate(hit: Row, size: number) {
    const row = get.get(hit.rowid!)!;
    if (ctx.hidden.has(String(row.id))) return;
    const match = passage(row, size, true);
    const marks = ctx.marks.get(String(row.id)) ?? [];
    const key = JSON.stringify([row.kind, match.body, marks, match.answerOnly && row.answering]);
    return { row, match, key, size };
  }

  type Candidate = NonNullable<ReturnType<typeof candidate>>;
  function* distinct(hits: Iterable<Row>) {
    // Equal texts tie newest first. For cut passages look ahead one page
    // for newer copies whose unseen suffix gave them a lower rank.
    const pending = new Map<string, Candidate>();
    function* ready(flush: boolean) {
      for (const [key, entry] of pending) {
        if (!flush && pending.size <= 16 && entry.match.body.includes("[…]")) break;
        pending.delete(key);
        if (seen.has(Number(entry.row.rowid))) continue;
        shown.add(key);
        yield entry;
      }
    }
    for (const hit of hits) {
      if (seen.has(Number(hit.rowid))) continue;
      const entry = candidate(hit, 1200);
      if (!entry || shown.has(entry.key)) continue;
      const old = pending.get(entry.key)?.row;
      const row = entry.row;
      if (
        !old ||
        String(row.at) > String(old.at) ||
        (row.at === old.at && Number(row.rowid) > Number(old.rowid))
      )
        pending.set(entry.key, entry);
      yield* ready(false);
    }
    yield* ready(true);
  }

  function render({ row, match, size }: Candidate) {
    const block: string[] = [];
    const numbers = new Set<number>();
    function add(item: Row, label: string, text: string) {
      numbers.add(Number(item.rowid));
      block.push(label + header(item), ...(ctx.marks.get(String(item.id)) ?? []), text);
    }
    let text = match.render(Infinity);
    let source: Row | undefined;
    if (match.answerOnly && row.answeringAt) {
      source = answered.get(
        row.rowid!,
        row.answeringStart ?? row.answeringAt,
        row.answeringAt,
        row.answeringAt,
        choices.match,
        ...window.values,
      );
      if (
        !source &&
        row.harness === "claude-code" &&
        (!row.answeringSessionKey || row.answeringSessionKey === row.sessionKey) &&
        /^claude-(?:[0-9a-f-]{36}|[^-]+)-[1-9]\d*$/i.test(String(row.id)) &&
        inWindow.get(row.answeringAt, row.rowid!, ...window.values)
      )
        text = passage(row, size).render(Infinity);
    }
    add(row, "", text);
    if (source && !seen.has(Number(source.rowid)) && !ctx.hidden.has(String(source.id)))
      add(source, "Answering ", passage(source, 450, true).render(Infinity));
    for (const [label, item] of exchange(row)) {
      if (
        !item ||
        numbers.has(Number(item.rowid)) ||
        seen.has(Number(item.rowid)) ||
        ctx.hidden.has(String(item.id))
      )
        continue;
      const width = item.kind === "typed" ? 400 : 1200;
      const body = String(item.body);
      add(item, label + " ", quote(body.length > width ? body.slice(0, width) + "[…]" : body));
    }
    return { text: block.join("\n"), numbers };
  }

  function append(text: string, numbers: Set<number>) {
    for (const n of numbers) seen.add(n);
    lines.push(text);
    length += text.length + 1;
  }

  // Keep title hits newest first, with room left for ranked exchanges.
  const titleLimit = Math.min(length + 6000, 28999);
  let count = 0;
  for (const hit of choices.namedHits ?? []) {
    const entry = candidate(hit, 400);
    if (!entry || shown.has(entry.key) || seen.has(Number(hit.rowid))) continue;
    const { text, numbers } = render(entry);
    const result = count ? text : "Newest typed in matching sessions\n" + text;
    if (length + result.length + 1 > titleLimit) break;
    append(result, numbers);
    shown.add(entry.key);
    if (++count === 12) break;
  }
  for (const entry of ordered(choices.groups.map((group) => distinct(group.hits)))) {
    const { text, numbers } = render(entry);
    if (length + text.length + 1 >= 29000) break;
    append(text, numbers);
    if (length >= 20000) break;
  }
  if (lines.length === notes.length) lines.push("No entries.");
  return [...lines, footer].join("\n");
}

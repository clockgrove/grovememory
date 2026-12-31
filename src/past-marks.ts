import type { DatabaseSync } from "node:sqlite";
import type { Item } from "./items.ts";
import { deadlineOf, standings, type Standing } from "./view.ts";

function change(
  one: Standing,
  all: ReadonlyMap<string, Standing>,
  hidden: ReadonlySet<string>,
  local: (at: string) => string,
) {
  const { state, by, correction, shown } = one;
  if (state === "replaced" && by) {
    if (hidden.has(by.message) || (by.permission && (!by.permission.all || by.lasts === "once")))
      return "";
    // Choosing an earlier decision again can displace a later one.
    const tap = all.get(by.id)?.correction;
    const at = by.saidAt < one.decision.saidAt && tap ? tap.saidAt : by.saidAt;
    return ` Replaced at ${local(at)} by ${JSON.stringify(by.text)}`;
  }
  if (state === "ended") {
    const at = by?.saidAt ?? correction?.saidAt;
    if (at) return ` Ended at ${local(at)}.`;
  }
  if (state === "happened" && shown) {
    const verb = shown.at === deadlineOf(one) ? "Expired" : "Ended";
    return ` ${verb} at ${local(shown.at)}.`;
  }
}

/** The record can be ahead of the history scan. Only a known agent entry rules out a source. */
export function pastMarks(
  db: DatabaseSync,
  record: readonly Item[],
  hidden: ReadonlySet<string>,
  local: (at: string) => string,
) {
  const marks = new Map<string, string[]>();
  const sources = new Set(
    record.flatMap((item) => (item.kind === "decision" ? [item.message] : [])),
  );
  if (!sources.size) return marks;
  const agents = new Set<string>();
  const aliases = new Map<string, string>();
  const rows = db
    .prepare(`SELECT j.value AS source, a.current, EXISTS (
      SELECT 1 FROM entries WHERE id=coalesce(a.current,j.value)
      AND (kind!='typed' OR helper!='' OR unattended)
    ) AS agent FROM json_each(?) j LEFT JOIN aliases a ON a.legacy=j.value`)
    .iterate(JSON.stringify([...sources]));
  for (const row of rows) {
    const source = String(row.source);
    if (row.current) aliases.set(source, String(row.current));
    if (row.agent) agents.add(source);
  }
  const items = record.flatMap((item): Item[] => {
    if (item.kind === "decision" && agents.has(item.message)) return [];
    if (item.kind !== "evidence") return [item];
    return [{ ...item, shows: item.shows.filter((show) => show.shownBy?.whose !== "session") }];
  });
  const all = standings(items);
  for (const one of all.values()) {
    const { message, text } = one.decision;
    const current = one.state === "again" && one.by ? all.get(one.by.id) : one;
    if (!current) continue;
    const detail = change(current, all, hidden, local);
    if (detail === undefined) continue;
    const id = aliases.get(message) ?? message;
    const lines = marks.get(id) ?? [];
    lines.push(`No longer holds: ${JSON.stringify(text)}${detail}`);
    marks.set(id, lines);
  }
  return marks;
}

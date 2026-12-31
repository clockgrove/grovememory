import type { DatabaseSync } from "node:sqlite";
import { quote } from "./past-quote.ts";
import type { Item } from "./items.ts";
import { deadlineOf, standings, type Standing } from "./view.ts";

function change(
  one: Standing,
  hidden: Pick<ReadonlySet<string>, "has"> | undefined,
  local: (at: string) => string,
) {
  const { state, by, correction, shown } = one;
  if (
    (state === "ended" || state === "replaced") &&
    by &&
    hidden &&
    (hidden.has(by.message) || (by.permission && (!by.permission.all || by.lasts === "once")))
  )
    return "";
  if (state === "replaced" && by) {
    const at = one.replacedAt ?? by.saidAt;
    return hidden
      ? ` Replaced at ${local(at)} by\n${quote(by.text)}`
      : ` Replaced at ${local(at)} by ${JSON.stringify(by.text)}`;
  }
  if (state === "ended") {
    const at = by?.saidAt ?? correction?.saidAt;
    if (at) return ` Ended at ${local(at)}.`;
  }
  if (state === "happened" && shown && shown.shownBy?.whose !== "session") {
    const verb = shown.at === deadlineOf(one) ? "Expired" : "Ended";
    return ` ${verb} at ${local(shown.at)}.`;
  }
}

/** Only the local owner passes undefined for hidden, including private replacements.
 * The record can be ahead of the history scan. Only a known agent entry rules out a source. */
export function pastMarks(
  db: DatabaseSync,
  record: readonly Item[],
  hidden: Pick<ReadonlySet<string>, "has"> | undefined,
  local: (at: string) => string,
) {
  const marks = new Map<string, string[]>();
  const sources = new Set(
    record.flatMap((item) => (item.kind === "decision" ? [item.message] : [])),
  );
  if (!record.length) return marks;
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
  // A leaning taken up by the agent is saved under the next typed message.
  const adopted = new Set<string>();
  for (const item of record) {
    if (item.kind !== "evidence") continue;
    for (const show of item.shows)
      if (show.became === "taken up" && show.shownBy?.whose === "session")
        adopted.add(`${show.decision}-up`);
  }
  const items = record.filter(
    (item) => item.kind !== "decision" || (!agents.has(item.message) && !adopted.has(item.id)),
  );
  const all = standings(items);
  for (const one of all.values()) {
    const { message, text } = one.decision;
    const current = one.state === "again" && one.by ? all.get(one.by.id) : one;
    if (!current) continue;
    const detail = change(current, hidden, local);
    if (detail === undefined) continue;
    const id = aliases.get(message) ?? message;
    const lines = marks.get(id) ?? [];
    lines.push(
      hidden
        ? `No longer holds:\n${quote(text)}${detail ? "\n" + detail.trimStart() : ""}`
        : `No longer holds: ${JSON.stringify(text)}${detail}`,
    );
    marks.set(id, lines);
  }
  return marks;
}

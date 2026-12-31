import { existsSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { timeZoneOf } from "./days.ts";
import { historyFile, historyRunning } from "./history-store.ts";
import { folderIn, openRecord } from "./open.ts";
import { Ready } from "./ready.ts";
import { find } from "./past-find.ts";
import { pastMarks } from "./past-marks.ts";
import { pastInputs } from "./past-tools.ts";
import { clock, entryParts, filters, historyStatus } from "./past.ts";

export interface OwnerEntry {
  number: number;
  header: string;
  marks: string[];
  answer?: string;
  answerMatched?: boolean;
  text: string;
  follow?: string;
}
export interface OwnerHistory {
  notes: string[];
  lists?: { label: string; entries: OwnerEntry[] }[];
  session?: { entries: OwnerEntry[]; earlier?: number; later?: number; selected: number };
}

/** A fresh snapshot for each view. Only the owner may see every permission. */
export async function ownerHistory(
  env: NodeJS.ProcessEnv,
  form?: URLSearchParams,
): Promise<OwnerHistory> {
  const record = folderIn(env);
  const file = historyFile(record);
  if (!existsSync(file))
    return {
      notes: [
        historyRunning(record)
          ? "No session history yet. The service is running."
          : "No session history yet. The history service is not running.",
      ],
    };
  using db = new DatabaseSync(file, { readOnly: true, timeout: 3000 });
  db.exec("PRAGMA temp_store=MEMORY; BEGIN");
  const notes = historyStatus(db, record);
  if (!form) return { notes };

  const zone = timeZoneOf(env);
  const local = clock(zone);
  const items = await new Ready(record).past(openRecord(env));
  const marks = pastMarks(db, items.marks, undefined, local);
  type Row = Record<string, SQLOutputValue>;
  function entry(
    row: Row,
    parts: Pick<OwnerEntry, "answer" | "answerMatched" | "text" | "follow">,
  ): OwnerEntry {
    const source = row.title || String(row.session).slice(0, 12);
    const who = row.helper
      ? "helper " + row.helper
      : row.unattended
        ? "unattended run"
        : row.kind === "typed"
          ? "You"
          : row.kind === "run"
            ? "Agent ran"
            : "Agent";

    return {
      number: Number(row.rowid),
      header: [local(String(row.at)), source, row.harness, who, row.project, "#" + row.rowid]
        .filter(Boolean)
        .join(" · "),
      marks: marks.get(String(row.id)) ?? [],
      ...parts,
    };
  }
  if (form.has("entry")) {
    const selected = Number(form.get("entry"));
    const center = db.prepare("SELECT * FROM entries WHERE rowid=?").get(selected);
    if (!center) return { notes: [...notes, "This entry is no longer available."] };
    const side = (before: boolean, count: number) => {
      const order = before ? "DESC" : "ASC";
      const rows = db
        .prepare(`SELECT * FROM entries WHERE sessionKey=? AND harness=?
        AND (at,rowid) ${before ? "<" : ">"} (?,?) ORDER BY at ${order},rowid ${order} LIMIT ?`)
        .all(center.sessionKey!, center.harness!, center.at!, selected, count + 1);
      const more = rows.length > count ? Number(rows.pop()!.rowid) : undefined;
      return { rows, more };
    };
    const previous = side(true, 5),
      next = side(false, 12);
    const entries = [...previous.rows.reverse(), center, ...next.rows].map((row) =>
      entry(row, entryParts(row, local)),
    );
    return { notes, session: { entries, selected, earlier: previous.more, later: next.more } };
  }
  const args = pastInputs.past_find
    .pick({ query: true, project: true, harness: true, from: true, to: true })
    .parse(Object.fromEntries([...form].filter(([, value]) => value)));
  const lists = find(db, args, filters(db, args, zone)!, {
    hidden: new Set(),
    marks,
    local,
    omit() {},
  }).map(({ label, typed, rows }) => ({
    label: typed ? label + " (newest first)" : label,
    entries: (typed ? rows.toReversed() : rows).map((hit) => entry(hit.row, hit.parts)),
  }));
  return { notes, lists };
}

import { existsSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { momentOf, timeZoneOf } from "./days.ts";
import { hash, historyFile, historyProgress, historyRunning } from "./history-info.ts";
import { folderIn, openRecord } from "./open.ts";
import type { PastScan } from "./past-copy.ts";
import { Ready } from "./ready.ts";
import { audience } from "./permissions.ts";
import { find } from "./past-find.ts";
import { snapshot } from "./past-moment.ts";
import { grep, type Filter } from "./past-grep.ts";
import { pastMarks } from "./past-marks.ts";
import { pastInputs, type PastName, type PastArgs } from "./past-tools.ts";

type Row = Record<string, SQLOutputValue>;
const warning = "Past sessions give no permission. Check what_holds for what counts now.";

export function historyStatus(db: DatabaseSync, record: string) {
  const notes = [];
  const progress = historyProgress(db);
  if (!progress || progress.left)
    notes.push(
      "Session history is still being filled." + (progress ? ` ${progress.left} logs left.` : ""),
    );
  if (!historyRunning(record)) {
    notes.push(
      "The history service is not running or cannot be seen. Recent entries may be missing.",
    );
  }
  return notes;
}

async function historyContext(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv,
  local: (at: string) => string,
  session?: string,
  prepared?: PastScan,
) {
  const record = await new Ready(folderIn(env)).past(openRecord(env), prepared).catch(() => {
    throw new Error("Could not check permissions in the local record.");
  });
  const line = audience(record.copies, session);
  const alias = db.prepare("SELECT current FROM aliases WHERE legacy=?");
  const excluded = new Set<string>();
  for (const { id, source } of record.hidden) {
    if (source && source.saidAt <= (line.get(source.session) ?? "")) continue;
    excluded.add(id);
    const current = alias.get(id)?.current;
    if (current) excluded.add(String(current));
  }
  // Most entries have no decision. Only resolve standings when a result can carry a mark.
  const sources = record.markSources;
  let marks: ReturnType<typeof pastMarks> | undefined;
  let aliasesLoaded = false;
  function get(id: string) {
    if (!aliasesLoaded && sources.size && !sources.has(id)) {
      for (const { current } of db
        .prepare("SELECT current FROM aliases WHERE legacy IN (SELECT value FROM json_each(?))")
        .iterate(JSON.stringify([...sources])))
        sources.add(String(current));
      aliasesLoaded = true;
    }
    if (!sources.has(id)) return;
    marks ??= pastMarks(db, record.marks, excluded, local);
    return marks.get(id);
  }
  return { hidden: excluded, marks: { get } };
}

export function clock(zone: string) {
  const year = new Date().toLocaleString("en-US", { timeZone: zone, year: "numeric" });
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return (value: string) => formatter.format(new Date(value)).replace(", " + year + ",", ",");
}

function moment(time: string, zone: string) {
  if (/^\d{4}-\d\d-\d\d[Tt ]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(time))
    return new Date(
      Temporal.PlainDateTime.from(time).toZonedDateTime(zone).epochMilliseconds,
    ).toISOString();
  return momentOf(time, zone);
}

export function filters(db: DatabaseSync, args: PastArgs, zone: string): Filter | undefined {
  const terms = ["1"];
  const values: Filter["values"] = [];
  if (args.session !== undefined) {
    const key = "s" + hash(args.session);
    const part = args.session.toLowerCase();
    const keys = [];
    for (const row of db.prepare("SELECT key,harness,session,title FROM sessions").iterate()) {
      if (args.harness && args.harness !== row.harness) continue;
      if (
        row.key === key ||
        String(row.session ?? "").startsWith(args.session) ||
        String(row.title ?? "")
          .toLowerCase()
          .includes(part)
      )
        keys.push([row.key, row.harness]);
    }
    if (!keys.length) return;
    terms.push("(sessionKey,harness) IN (SELECT value->>0,value->>1 FROM json_each(?))");
    values.push(JSON.stringify(keys));
  }
  if (args.project !== undefined) {
    terms.push("projectKey IN (SELECT key FROM projects WHERE key=? OR project=?)");
    values.push("p" + hash(args.project), args.project);
  }
  if (args.kind === "said") terms.push("kind IN ('said','message')");
  else if (args.kind) {
    terms.push("kind=?");
    values.push(args.kind);
  }
  if (args.harness) {
    terms.push("sessionKey IN (SELECT key FROM sessions WHERE harness=?) AND harness=?");
    values.push(args.harness);
    values.push(args.harness);
  }
  if (args.from) {
    terms.push("at>=?");
    values.push(moment(args.from, zone));
  }
  if (args.to) {
    const cursor = /^(.+Z)#([1-9]\d*)$/.exec(args.to);
    if (cursor) {
      terms.push("(at,rowid)<(?,?)");
      values.push(moment(cursor[1]!, zone), Number(cursor[2]));
    } else {
      terms.push("at<?");
      values.push(moment(args.to, zone));
    }
  }
  return { where: terms.join(" AND "), values, timed: !!(args.from || args.to) };
}

const gap = "[…]";
function ends(text: string, max: number) {
  if (text.length <= max) return text;
  if (max < 5) return gap.slice(0, Math.max(0, max));
  const n = Math.floor((max - gap.length) / 2);
  return text.slice(0, n) + gap + text.slice(-n);
}

// Reuse the selected rows. Only passages shrink when many long entries share an answer.
type Line = string | ((max: number) => string);
function fit(lines: Line[], high = 3000) {
  const render = (max: number) =>
    lines.map((line) => (typeof line === "string" ? line : line(max))).join("\n");
  const full = render(high);
  if (full.length < 29000) return full;
  let low = 16;
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (render(mid).length < 29000) low = mid;
    else high = mid;
  }
  const compact = render(low);
  if (compact.length < 29000) return compact;
  // Even the headers can overflow with unusually long titles or many concurrent calls.
  const share = Math.floor(28999 / lines.length) - 1;
  return lines
    .map((line) => ends(typeof line === "string" ? line : line(low), share))
    .join("\n")
    .slice(0, 28999);
}

export function entryHeader(row: Row, local: (at: string) => string) {
  const who = row.helper
    ? "helper " + row.helper
    : row.unattended
      ? "unattended run"
      : row.kind === "typed"
        ? "person"
        : "agent";
  const source = row.title ? JSON.stringify(row.title) : String(row.session).slice(0, 12);
  return `#${row.rowid} ${local(String(row.at))} ${row.harness} ${source} · ${who} · ${row.kind}`;
}

function answering(row: Row, local: (at: string) => string) {
  return row.answering
    ? `Answering${row.answeringAt ? " " + local(String(row.answeringAt)) : ""}: `
    : "";
}

export function entryParts(row: Row, local: (at: string) => string, at?: string) {
  const finish = Date.parse(String(row.at)) + Number(row.durationMs);
  const status =
    row.kind !== "run"
      ? ""
      : row.durationMs === null
        ? "No result recorded"
        : at && finish > Date.parse(at)
          ? "Still running until " + local(new Date(finish).toISOString())
          : `${row.failed ? "Failed" : "Finished"} (${row.durationMs} ms) ${row.result ?? ""}`;
  return {
    answer: row.answering ? answering(row, local) + row.answering : undefined,
    text: [row.name, row.body, status].filter(Boolean).join("\n"),
  };
}

async function lookup(
  db: DatabaseSync,
  file: string,
  name: PastName,
  input: unknown,
  env: NodeJS.ProcessEnv,
  notes: string[],
  session?: string,
  grepTimeoutMs?: number,
  prepared?: PastScan,
) {
  const args: PastArgs = pastInputs[name].parse(input);
  const zone = timeZoneOf(env);
  const local = clock(zone);
  // Keep entry numbers stable between selecting hits and fetching their passages.
  if (name !== "past_grep") db.exec("BEGIN");
  const filter = filters(db, args, zone);
  if (!filter) return fit([...notes, "No matching session."]);
  const { where, values } = filter;
  const { hidden, marks } = await historyContext(db, env, local, session, prepared);
  const lines: Line[] = [];
  let omitted = false;
  const at = args.at ? moment(args.at, zone) : undefined;
  function entry(row: Row, passage: (max: number) => string) {
    const header = entryHeader(row, local);
    const labels = marks.get(String(row.id)) ?? [];
    lines.push((max) =>
      [header, ...labels.map((label) => ends(label, max)), passage(max)].join("\n"),
    );
  }
  // An entry asked for by itself gets the whole answer, so that reading a long one takes no series of calls.
  const alone =
    !!args.entry && (args.start !== undefined || (args.before === 0 && args.after === 0));
  function read(row: Row, snapshot = false) {
    const start = args.entry === row.rowid ? (args.start ?? 0) : 0;
    const parts = entryParts(row, local, snapshot ? at : undefined);
    const text = [parts.answer, parts.text].filter(Boolean).join("\n").slice(start);
    entry(row, (max) => {
      const size = alone ? max : Math.min(max, snapshot ? 500 : row.kind === "run" ? 1800 : 2500);
      if (text.length <= size) return text;
      const next = start + (alone ? size : Math.floor((size - gap.length) / 2));
      return (
        (alone ? text.slice(0, size) + gap : ends(text, size)) +
        "\nUse past_read " +
        JSON.stringify({ entry: row.rowid, start: next }) +
        " for more."
      );
    });
  }
  function take(rows: Iterable<Row>, count: number) {
    const result = [];
    for (const row of rows) {
      if (hidden.has(String(row.id))) {
        omitted = true;
        continue;
      }
      result.push(row);
      if (result.length === count) break;
    }
    return result;
  }
  function earlier(
    row: { at?: SQLOutputValue; rowid?: SQLOutputValue },
    previous: { at?: SQLOutputValue },
  ) {
    const tie = previous.at === row.at ? "#" + row.rowid : "";
    lines.push(`For earlier entries use "to":"${row.at}${tie}".`);
  }
  if (args.query !== undefined) {
    for (const section of find(db, args, filter, {
      hidden,
      marks,
      local,
      omit: () => {
        omitted = true;
      },
    })) {
      lines.push(section.typed ? section.label + " (newest last)" : section.label);
      if (!section.rows.length) lines.push("No entries.");
      for (const hit of section.rows)
        entry(hit.row, (max) => (hit.body.length <= max ? hit.body : hit.render(max)));
    }
    lines.push("Narrow with kind, from and to. Use past_read with an entry number for more.");
  } else if (args.pattern !== undefined) {
    const result = await grep(
      db,
      { ...filter, file, pattern: args.pattern, flags: args.flags ?? "i", hidden, take: 26 },
      grepTimeoutMs,
    );
    omitted = result.omitted;
    lines.push(`${result.count} matches. Narrow with kind, session, from or to.`);
    const get = db.prepare("SELECT * FROM entries WHERE rowid=? AND id=?");
    const previous = result.hits.length > 25 ? result.hits.shift() : undefined;
    for (const hit of result.hits) {
      const row = get.get(hit.rowid, hit.id);
      if (!row) continue;
      const text = String(row[hit.field]);
      entry(row, (max) => {
        const context = Math.max(0, max - hit.length);
        const first = Math.max(0, hit.index - Math.min(250, Math.floor((context * 5) / 12)));
        const end = Math.min(
          text.length,
          hit.index + hit.length + Math.min(350, Math.ceil((context * 7) / 12)),
        );
        return (
          (first ? gap : "") + ends(text.slice(first, end), max) + (end < text.length ? gap : "")
        );
      });
    }
    if (previous) earlier(result.hits[0]!, previous);
    lines.push("Use past_read with an entry number for more.");
  } else if (name === "past_typed") {
    const rows = take(
      db
        .prepare(
          `SELECT * FROM entries WHERE ${where} AND kind='typed' ORDER BY at DESC,rowid DESC`,
        )
        .iterate(...values),
      61,
    );
    const previous = rows.length > 60 ? rows.pop() : undefined;
    lines.push("Person typed (newest last)");
    for (const row of rows.reverse()) {
      const text = String(row.body ?? "");
      entry(row, (max) => {
        const size = Math.min(700, max);
        const tail = String(row.answering ?? "");
        const n = Math.min(450, Math.max(0, max - text.length));
        const reply =
          text.length < 80 && tail && n
            ? answering(row, local) + (tail.length > n ? gap : "") + tail.slice(-n) + "\n"
            : "";
        return reply + (text.length > size ? text.slice(0, size) + gap : text);
      });
    }
    if (!rows.length) lines.push("No entries.");
    if (previous) earlier(rows[0]!, previous);
    lines.push("Use past_read with an entry number for more.");
  } else if (args.entry || (at && args.session)) {
    const center = args.entry
      ? db.prepare(`SELECT * FROM entries WHERE ${where} AND rowid=?`).get(...values, args.entry)
      : undefined;
    if (args.entry && (!center || hidden.has(String(center.id)))) {
      omitted = !!center;
      lines.push("Entry unavailable.");
    } else if (center && args.start !== undefined) read(center);
    else {
      function side(before: boolean, count: number) {
        const direction = before ? "DESC" : "ASC";
        const test = center
          ? `sessionKey=? AND harness=? AND (at,rowid)${before ? "<" : ">"}(?,?)`
          : `at${before ? "<" : ">="}?`;
        const bind = center
          ? [
              String(center.sessionKey),
              String(center.harness),
              String(center.at),
              Number(center.rowid),
            ]
          : [at!];
        const rows = take(
          db
            .prepare(
              `SELECT * FROM entries WHERE ${where} AND ${test} ORDER BY at ${direction},rowid ${direction}`,
            )
            .iterate(...values, ...bind),
          count + 1,
        );
        const more = rows.length > count ? rows.pop() : undefined;
        return { rows, more };
      }
      const prev = side(true, args.before ?? 5);
      const next = side(false, args.after ?? 12);
      if (prev.more) lines.push(`Earlier: use past_read {"entry":${prev.more.rowid}}.`);
      for (const row of prev.rows.reverse()) read(row);
      if (center) read(center);
      for (const row of next.rows) read(row);
      if (next.more) lines.push(`Later: use past_read {"entry":${next.more.rowid}}.`);
    }
  } else if (at) {
    const view = snapshot(db, at, filter, hidden);
    omitted = view.omitted;
    lines.push("Running calls");
    if (!view.running.length) lines.push("None.");
    for (const row of view.running) read(row, true);
    lines.push("Recent sessions");
    for (const group of view.sessions) {
      if (group.earlier) lines.push(`Earlier: use past_read {"entry":${group.earlier}}.`);
      for (const row of group.rows) read(row, true);
      if (group.next)
        lines.push(`Next: ${local(group.next)}. Use past_read {"entry":${group.later}}.`);
      else if (!group.hiddenNext) lines.push("Nothing came after.");
    }
    if (view.more) lines.push("More sessions were active. Give session with at to read one.");
  } else throw new Error("Give an entry or a moment (at).");
  if (omitted) notes.push("A permission message was left out.");
  return fit([...notes, ...(lines.length ? lines : ["No entries."])], alone ? 29000 : undefined);
}
export async function past(
  name: PastName,
  input: unknown,
  env: NodeJS.ProcessEnv,
  session?: string,
  grepTimeoutMs?: number,
  prepared?: PastScan,
) {
  const record = folderIn(env);
  const file = historyFile(record);
  const notes = [warning];
  let isError = false;
  if (!existsSync(file))
    notes.push("No session history yet. The service may be stopped or still filling the store.");
  else {
    try {
      using db = new DatabaseSync(file, { readOnly: true, timeout: 3000 });
      db.exec("PRAGMA temp_store=MEMORY");
      notes.push(...historyStatus(db, record));
      const text = await lookup(
        db,
        file,
        name,
        input,
        env,
        notes,
        session,
        grepTimeoutMs,
        prepared,
      );
      return { content: [{ type: "text" as const, text }], isError };
    } catch (error) {
      isError = true;
      notes.push(error instanceof Error ? error.message : "Could not read session history.");
    }
  }
  return {
    content: [{ type: "text" as const, text: notes.join("\n\n").slice(0, 28999) }],
    isError,
  };
}

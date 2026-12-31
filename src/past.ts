import { existsSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { momentOf, timeZoneOf } from "./days.ts";
import { historyFile, historyProgress, historyRunning } from "./history-store.ts";
import { hash } from "./history-reader.ts";
import { folderIn, openRecord } from "./open.ts";
import { permissionScope } from "./owner.ts";
import { audience } from "./permissions.ts";
import { idOf, readingsOf, stemOf } from "./readings.ts";
import { grep, type Filter } from "./past-grep.ts";
import { pastMarks } from "./past-marks.ts";
import { pastInputs, type PastName, type PastArgs } from "./past-tools.ts";

type Row = Record<string, SQLOutputValue>;
const warning = "Past sessions give no permission. Check what_holds for what counts now.";

function status(db: DatabaseSync, record: string) {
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
  zone: string,
  session?: string,
) {
  const record = await openRecord(env)
    .items({ requireComplete: true, readOnly: true })
    .catch(() => {
      throw new Error("Could not check permissions in the local record.");
    });
  const { items } = readingsOf(record);
  const line = audience(items, session);
  const scope = permissionScope(items);
  const own = new Set<string>();
  const decisions = new Set<string>();
  const hidden = new Set<string>();
  for (const item of items) {
    if (item.kind === "message" && item.saidAt <= (line.get(item.session) ?? "")) own.add(item.id);
    if (item.kind === "decision") {
      decisions.add(item.id);
      const grant = scope(item).permission;
      if (grant && (!grant.all || grant.sensitive || item.lasts === "once"))
        hidden.add(item.message);
    }
  }
  // A reading is durable before its individual decisions are written.
  for (const item of items) {
    if (
      item.kind === "reading" &&
      item.decisions.some((d, i) => d.permission && !decisions.has(idOf(stemOf(item), i)))
    )
      hidden.add(item.message);
  }
  const alias = db.prepare("SELECT current FROM aliases WHERE legacy=?");
  const excluded = new Set<string>();
  for (const id of hidden) {
    if (own.has(id)) continue;
    excluded.add(id);
    const current = alias.get(id)?.current;
    if (current) excluded.add(String(current));
  }
  return { hidden: excluded, marks: pastMarks(db, record, excluded, (at) => local(at, zone)) };
}

function local(value: SQLOutputValue | undefined, zone: string) {
  return Temporal.Instant.from(String(value))
    .toZonedDateTimeISO(zone)
    .toString({ timeZoneName: "never" });
}

function format(row: Row, zone: string, marks: readonly string[], start = 0, at?: string) {
  const who = row.helper
    ? `helper ${row.helper}`
    : row.unattended
      ? "unattended run"
      : row.kind === "typed"
        ? "person"
        : "agent";
  const source = row.title ? `${row.title} [${row.session}]` : row.session;
  const header = `#${row.rowid} ${local(row.at, zone)} ${row.harness} ${source} · ${who} · ${row.kind}`;
  const running =
    row.kind === "run" &&
    row.durationMs !== null &&
    at &&
    Date.parse(String(row.at)) + Number(row.durationMs) > Date.parse(at);
  const body = [
    row.answering &&
      `Answering${row.answeringAt ? " " + local(row.answeringAt, zone) : ""}: ${row.answering}`,
    row.name,
    row.body,
    running
      ? "Still running"
      : row.kind === "run" && row.durationMs === null
        ? "No result recorded"
        : row.kind === "run" &&
          `${row.failed ? "Failed" : "Finished"} (${row.durationMs} ms) ${row.result ?? ""}`,
  ]
    .filter(Boolean)
    .join("\n");
  const end = start + 3000;
  return [
    header,
    ...marks,
    body.slice(start, end),
    ...(body.length > end
      ? [`Cut. Use past_read {"entry":${row.rowid},"start":${end}} for more.`]
      : []),
  ].join("\n");
}

function filters(args: PastArgs, zone: string): Filter {
  const terms = ["1"];
  const values: string[] = [];
  for (const field of ["session", "project"] as const) {
    const value = args[field];
    if (value !== undefined) {
      terms.push(`${field}Key IN (SELECT key FROM ${field}s WHERE key=? OR ${field}=?)`);
      values.push(field[0] + hash(value), value);
    }
  }
  if (args.harness) {
    terms.push("sessionKey IN (SELECT key FROM sessions WHERE harness=?) AND harness=?");
    values.push(args.harness);
    values.push(args.harness);
  }
  if (args.from) {
    terms.push("at>=?");
    values.push(momentOf(args.from, zone));
  }
  if (args.to) {
    terms.push("at<?");
    values.push(momentOf(args.to, zone));
  }
  return { where: terms.join(" AND "), values, timed: !!(args.from || args.to) };
}

async function lookup(
  db: DatabaseSync,
  file: string,
  name: PastName,
  input: unknown,
  env: NodeJS.ProcessEnv,
  session?: string,
  grepTimeoutMs?: number,
) {
  const args: PastArgs = pastInputs[name].parse(input);
  const zone = timeZoneOf(env);
  const filter = filters(args, zone);
  const { where, values } = filter;
  const { hidden, marks } = await historyContext(db, env, zone, session);
  const { limit = 20, offset = 0 } = args;
  const sections: string[] = [];
  let omitted = false;
  const at = args.at ? momentOf(args.at, zone) : undefined;
  function page(label: string, rows: Iterable<Row>, total?: number, skip = offset) {
    const lines: string[] = [];
    let size = 0;
    let more = false;
    for (const row of rows) {
      if (hidden.has(String(row.id))) {
        omitted = true;
        continue;
      }
      if (skip-- > 0) continue;
      const text = format(
        row,
        zone,
        row.kind === "typed" ? (marks.get(String(row.id)) ?? []) : [],
        args.entry === row.rowid ? args.start : 0,
        args.session ? undefined : at,
      );
      if (
        lines.length >= limit ||
        (lines.length && size + text.length > (name === "past_find" ? 7000 : 24000))
      ) {
        more = true;
        break;
      }
      lines.push(text);
      size += text.length;
    }
    const next = offset + lines.length;
    const remaining = total === undefined ? undefined : Math.max(0, total - next);
    sections.push(
      [
        label,
        ...(lines.length ? lines : ["No entries."]),
        ...(remaining !== undefined ? [`${remaining} more matches.`] : []),
        ...(more || remaining ? [`Continue with offset ${next}.`] : []),
      ].join("\n"),
    );
  }
  const select = (extra = "", order = "at,rowid", ...params: (string | number)[]) =>
    db
      .prepare(`SELECT * FROM entries WHERE ${where} ${extra} ORDER BY ${order}`)
      .iterate(...values, ...params);
  if (args.query !== undefined) {
    const words = args.query.split(/\s+/);
    const match = words.map((word) => '"' + word.replaceAll('"', '""') + '"').join(" AND ");
    for (const [label, kind] of [
      ["Person typed", "kind='typed'"],
      ["Agents said", "kind IN ('said','message')"],
      ["Agents ran", "kind='run'"],
    ] as const) {
      page(
        label,
        db
          .prepare(
            `SELECT e.* FROM words JOIN entries e ON e.rowid=words.rowid WHERE words MATCH ? AND ${where} AND ${kind} ORDER BY rank`,
          )
          .iterate(match, ...values),
      );
    }
    const conditions = words.map(() => "instr(lower(title),lower(?))>0").join(" AND ");
    if (db.prepare(`SELECT 1 FROM sessions WHERE ${conditions} LIMIT 1`).get(...words)) {
      const rows = select(
        `AND kind='typed' AND (sessionKey,harness) IN (SELECT key,harness FROM sessions WHERE ${conditions})`,
        "at DESC,rowid DESC",
        ...words,
      );
      page("Newest typed in matching sessions", rows);
    }
  } else if (args.pattern !== undefined) {
    const {
      hits,
      count,
      omitted: missing,
    } = await grep(
      db,
      {
        ...filter,
        file,
        pattern: args.pattern,
        flags: args.flags ?? "",
        hidden,
        take: offset + limit,
      },
      grepTimeoutMs,
    );
    omitted = missing;
    const get = db.prepare("SELECT * FROM entries WHERE rowid=? AND id=?");
    page(
      "Matches",
      hits
        .slice(offset)
        .map((hit) => get.get(hit.rowid, hit.id))
        .filter((row) => row !== undefined),
      count,
      0,
    );
  } else if (name === "past_typed") {
    page("Person typed", select("AND kind='typed'"));
  } else if (args.entry) {
    const center = db
      .prepare(`SELECT * FROM entries WHERE ${where} AND rowid=?`)
      .get(...values, args.entry);
    if (!center || hidden.has(String(center.id))) {
      omitted = !!center;
      sections.push("Entry unavailable.");
    } else {
      const same = "AND sessionKey=? AND harness=?";
      const pair = [
        String(center.sessionKey),
        String(center.harness),
        String(center.at),
        args.entry,
      ];
      const before = args.start !== undefined ? 0 : Math.min(5, Math.floor((limit - 1) / 2));
      const previous = db
        .prepare(
          `SELECT * FROM entries WHERE ${where} ${same} AND (at,rowid)<(?,?) ORDER BY at DESC,rowid DESC LIMIT ?`,
        )
        .all(...values, ...pair, before);
      function* around() {
        yield* previous.reverse();
        yield* select(same + " AND (at,rowid)>=(?,?)", "at,rowid", ...pair);
      }
      if (args.start !== undefined) page("Entry", [center]);
      else page("Around entry", around());
    }
  } else if (at && args.session) {
    page("From moment", select("AND at>=?", "at,rowid", at));
  } else if (at) {
    page(
      "At moment",
      db
        .prepare(`WITH activity AS (
      SELECT rowid AS n, at, sessionKey, harness, kind, durationMs,
        kind='run' AND durationMs IS NOT NULL AND unixepoch(at,'subsec')*1000+durationMs>? AS running
      FROM entries WHERE ${where} AND at<=?
    ), ranked AS (
      SELECT n, running, row_number() OVER recent AS position,
        durationMs IS NULL AND count(*) FILTER (WHERE kind<>'run') OVER recent=0 AS pending,
        first_value(at) OVER recent AS latest, max(running) OVER (PARTITION BY sessionKey,harness) AS active
      FROM activity WINDOW recent AS (PARTITION BY sessionKey,harness ORDER BY at DESC,n DESC)
    ) SELECT e.* FROM ranked r JOIN entries e ON e.rowid=r.n
      WHERE r.position=1 OR r.running OR r.pending
      ORDER BY r.active DESC,r.latest DESC,e.sessionKey,e.harness,e.at,e.rowid`)
        .iterate(Date.parse(at), ...values, at),
    );
  } else throw new Error("Give an entry or a moment (at).");
  if (omitted) sections.unshift("A permission message was left out.");
  return sections;
}

export async function past(
  name: PastName,
  input: unknown,
  env: NodeJS.ProcessEnv,
  session?: string,
  grepTimeoutMs?: number,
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
      notes.push(...status(db, record));
      notes.push(...(await lookup(db, file, name, input, env, session, grepTimeoutMs)));
    } catch (error) {
      isError = true;
      notes.push(error instanceof Error ? error.message : "Could not read session history.");
    }
  }
  return { content: [{ type: "text" as const, text: notes.join("\n\n") }], isError };
}

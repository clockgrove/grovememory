import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { Sink } from "./history.ts";
import { hash } from "./history-info.ts";
import { projectName } from "./items.ts";

export const openCodeRoot = () =>
  join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode");
export const openCodeDatabase = (root: string) => join(root, "opencode.db");
export const isOpenCodeRoot = (root: string) =>
  root === openCodeRoot() || (basename(root) === "opencode" && existsSync(openCodeDatabase(root)));

function snapshot(path: string) {
  // SQLite can create both sidecars even on a read-only connection to a closed
  // WAL database. Only use immutable for a checkpointed WAL with no live log.
  const fd = openSync(path, "r");
  const header = Buffer.alloc(20);
  try {
    readSync(fd, header);
  } finally {
    closeSync(fd);
  }
  const url = pathToFileURL(path);
  if (header[18] === 2) {
    if (!existsSync(path + "-wal")) url.searchParams.set("immutable", "1");
    else if (!existsSync(path + "-shm")) throw new Error("busy");
  }
  const db = new DatabaseSync(url.href, { readOnly: true, timeout: 0 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    if (
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='session_message'").get() &&
      db.prepare("SELECT 1 FROM session_message LIMIT 1").get()
    )
      throw new Error("unknown");
    db.prepare(`SELECT s.id,s.title,s.directory,s.parent_id,s.time_created,s.time_updated,
        m.id,m.time_created,m.data,p.id,p.rowid,p.time_created,p.time_updated,p.data
        FROM session s JOIN message m ON m.session_id=s.id
        JOIN part p ON p.message_id=m.id AND p.session_id=s.id LIMIT 0`).get();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openCodeProblem(root: string): `OpenCode ${string}` | undefined {
  try {
    snapshot(openCodeDatabase(root)).close();
  } catch (error) {
    return openCodeFailure(error);
  }
}

export function openCodeFailure(error: unknown): `OpenCode ${string}` {
  const { code, errcode, message } = error as NodeJS.ErrnoException & { errcode: number };
  if (code === "ENOENT") return "OpenCode database is missing.";
  if (errcode === 5 || errcode === 6 || message === "busy") return "OpenCode database is busy.";
  return "OpenCode database is unreadable or has an unknown format.";
}

export function openCodeStamp(path: string) {
  const file = statSync(path, { bigint: true });
  const wal = statSync(path + "-wal", { bigint: true, throwIfNoEntry: false });
  return {
    stamp: [file.dev, file.ino, file.ctimeNs, wal?.ino, wal?.ctimeNs, wal?.size].join("/"),
    size: Number(file.size),
    modified: Number(wal?.mtimeMs ?? file.mtimeMs),
  };
}

type Session = {
  first: number | null;
  id: string;
  title: string;
  directory: string;
  parent_id: string | null;
  time_updated: number;
  time_created: number;
};
type Part = {
  type: string;
  synthetic?: boolean;
  ignored?: boolean;
  text?: string;
  tool?: string;
  state?: {
    input?: unknown;
    status: string;
    output?: string;
    error?: string;
    time?: { start?: number; end?: number };
  };
};
type Row = {
  id: string;
  session_id: string;
  message_id: string;
  role: string;
  at: number;
  time_created: number;
  time_updated: number;
  data: string;
};
const parts = `SELECT p.id,p.session_id,p.message_id,p.time_created,p.time_updated,p.data,
  m.time_created AS at,json_extract(m.data,'$.role') AS role FROM part p
  JOIN message m ON m.id=p.message_id AND m.session_id=p.session_id`;
const iso = (time: number) => new Date(time).toISOString();

// The fork has fresh ids. Compare the prefix in message order, ignoring ids,
// and keep the longest match when more than one branch has the same opening.
function copied(db: DatabaseSync, session: Session, candidates: Session[]) {
  const ordered = db.prepare(parts + " WHERE p.session_id=? ORDER BY m.time_created,m.id,p.id");
  const signature = (row: Row) => {
    const p = JSON.parse(row.data) as Part;
    return JSON.stringify([
      row.at,
      row.role,
      p.type,
      p.text,
      p.synthetic,
      p.tool,
      p.state?.input,
      p.state?.output,
    ]);
  };
  let best: string | undefined;
  let prefix: string[] = [];
  const branch = db.prepare(ordered.sourceSQL);
  for (const { id } of candidates) {
    if (id === session.id) break;
    const original = ordered.iterate(id);
    const match: string[] = [];
    try {
      for (const row of branch.iterate(session.id)) {
        const other = original.next();
        if (other.done || signature(other.value as Row) !== signature(row as Row)) break;
        match.push(String(row.id));
      }
    } finally {
      original.return?.();
    }
    if (match.length && match.length >= prefix.length) {
      prefix = match;
      best = id;
    }
  }
  return { of: best, ids: new Set(prefix) };
}

export type Watermark = { row: number; updated: number; session: number };
export async function visitOpenCode(
  path: string,
  before: Watermark | undefined,
  sink: Sink,
  projects: Readonly<Record<string, string>> | undefined,
  title: (session: string, title: string, time: number) => void,
  link: (session: string, parent: string, copy: boolean) => void,
) {
  using db = snapshot(path);
  const sessions = new Map<string, Session>();
  // Titles are editable. Only compare content for sessions with the same opening time.
  const openings = new Map<string, Session[]>();
  const opening = (s: Session) => JSON.stringify([s.directory, s.first]);
  let latest = 0;
  for (const row of db
    .prepare(
      `SELECT id,title,directory,parent_id,time_created,time_updated,
        (SELECT min(time_created) FROM message WHERE session_id=session.id) AS first
       FROM session ORDER BY time_created,id`,
    )
    .iterate()) {
    const session = row as Session;
    sessions.set(session.id, session);
    const key = opening(session);
    const group = openings.get(key) ?? [];
    group.push(session);
    openings.set(key, group);
    latest = Math.max(latest, session.time_updated);
    if (session.parent_id) link(session.id, session.parent_id, false);
  }
  // A fork can append rows with old timestamps. A streaming part can be
  // completed in place. Track both and overlap the last millisecond for ties.
  const last = Number(db.prepare("SELECT coalesce(max(rowid),0) AS n FROM part").get()!.n);
  const since = before && before.row <= last ? before : undefined;
  let updated = since?.updated ?? 0;
  const changed = new Set<string>();
  const locations = new Map<string, string>();
  const forks = new Map<string, ReturnType<typeof copied>>();
  const rows = db.prepare(parts + " WHERE p.rowid>? OR p.time_updated>=? ORDER BY p.rowid");
  for (const data of rows.iterate(since?.row ?? 0, since?.updated ?? 0)) {
    const row = data as Row;
    updated = Math.max(updated, row.time_updated);
    const session = sessions.get(row.session_id);
    if (!session) continue;
    const candidates = openings.get(opening(session))!;
    if (candidates[0] !== session) {
      let fork = forks.get(session.id);
      if (!fork) {
        fork = copied(db, session, candidates);
        forks.set(session.id, fork);
        if (fork.of) link(session.id, fork.of, true);
      }
      if (fork.ids.has(row.id)) continue;
    }
    const part = JSON.parse(row.data) as Part;
    const folder = session.directory;
    if (!locations.has(folder)) {
      const { repositoryAt } = await import("./logs.ts");
      locations.set(folder, folder === homedir() ? "" : ((await repositoryAt(folder)) ?? folder));
    }
    const project = projectName(projects?.[session.id] ?? locations.get(folder)!);
    const source = {
      id: "opencode-" + hash(row.id),
      session: session.id,
      harness: "opencode",
      ...(project && { project }),
      ...(session.parent_id && { helper: session.id }),
    };
    changed.add(session.id);
    if (part.type === "text" && part.text && !part.synthetic && !part.ignored) {
      if (row.role === "user" && !session.parent_id)
        await sink.entry({ ...source, at: iso(row.at), kind: "typed", text: part.text });
      if (row.role === "assistant")
        await sink.entry({ ...source, at: iso(row.at), kind: "said", text: part.text });
    } else if (row.role === "assistant" && part.type === "tool" && part.tool && part.state) {
      const state = part.state;
      if (typeof (state.output ?? state.error ?? "") !== "string") throw new Error("unknown");
      await sink.entry({
        ...source,
        at: iso(state.time?.start ?? row.time_created),
        kind: "run",
        name: part.tool,
        input: state.input ?? {},
        running: true,
      });
      if (state.status === "completed" || state.status === "error")
        await sink.result(source.id, {
          ...source,
          at: iso(state.time?.end ?? row.time_updated),
          failed: state.status === "error",
          text: state.output ?? state.error ?? "",
        });
    }
  }
  for (const s of sessions.values())
    if (s.title && (changed.has(s.id) || s.time_updated >= (since?.session ?? 0)))
      title(s.id, s.title, s.time_updated);
  return { row: last, updated, session: latest };
}

import { searchAgents } from "./agents.ts";
import { t3, type T3Thread } from "./t3.ts";
/**
 * The store of past sessions: one SQLite file with a word index, filled from the session logs.
 *
 * Readers in threads of their own find, filter and redact the entries (`src/history-reader.ts`).
 * This file has the one writer. Every rule that decides what the store ends up with is here, and
 * each is written so that the order in which logs arrive does not matter:
 *
 * - A row that is in several logs is taken from the log with the lowest key, its result too.
 * - A call that any log shows was made while its session was off, or in what is left out, is gone.
 * - A session's title is the latest one; its marks only ever go from unset to set.
 * - What was erased or removed has its id in `removed` and never comes back.
 * - A batch is written only while the rules it was read under still hold.
 */
import {
  openCodeFailure,
  isOpenCodeRoot,
  openCodeDatabase,
  openCodeProblem,
  openCodeStamp,
} from "./opencode.ts";
import { hash, historyFile, historyFolder, serviceFile, type Progress } from "./history-info.ts";
export {
  historyFile,
  historyFolder,
  historyRunning,
  historyProgress,
  type Progress,
} from "./history-info.ts";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  type BigIntStats,
} from "node:fs";
import { stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { PiIndex, piWarning } from "./pi-roam.ts";
import { AntigravityIndex, conversation, type Details } from "./antigravity-entries.ts";
import { scriptFailed } from "./history.ts";
import {
  SETTINGS,
  type Ask,
  type EntryOp,
  type FromReader,
  type Job,
  type Op,
  type ReaderState,
  type ResultOp,
  type Rules,
  type ToReader,
} from "./history-reader.ts";
import { codexHome } from "./codex-entries.ts";
import { historyHeader, type LogOptions, scanLogs, unavailableFolder } from "./logs.ts";
import { openRecord, openRedactor } from "./open.ts";
import type { Redactor } from "./redact.ts";

const VERSION = 6;
// `items` has the only copy of each text; `words` has positions. A session's and a project's name
// are kept once. `entries` is what a reader asks.
const schema = `
CREATE TABLE logs(n INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, stamp TEXT, resume TEXT, reader TEXT);
CREATE TABLE pending(
  id TEXT PRIMARY KEY, at TEXT, sessionKey TEXT, projectKey TEXT,
  result TEXT, failed INTEGER, answered INTEGER, log INTEGER
);
CREATE TABLE flags(
  key TEXT, harness TEXT, marked INTEGER NOT NULL DEFAULT 0, human INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(key,harness)
) WITHOUT ROWID;
CREATE TABLE waiting(key TEXT, harness TEXT, log INTEGER, PRIMARY KEY(key,harness,log)) WITHOUT ROWID;
CREATE TABLE meta(name TEXT PRIMARY KEY, value TEXT);
CREATE TABLE sessions(
  n INTEGER PRIMARY KEY, harness TEXT NOT NULL, key TEXT NOT NULL, session TEXT,
  title TEXT, titled TEXT, UNIQUE(key,harness)
);
CREATE TABLE projects(n INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, project TEXT);
CREATE TABLE items(
  n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, at TEXT, s INTEGER NOT NULL, p INTEGER NOT NULL,
  helper TEXT, kind TEXT, name TEXT, body TEXT, result TEXT,
  completion TEXT, durationMs INTEGER, failed INTEGER, automated INTEGER NOT NULL,
  answering TEXT, answeringAt TEXT, answeringStart TEXT, model TEXT,
  answeringProjects TEXT, answeringSessionKey TEXT, log INTEGER NOT NULL, rlog INTEGER
);
CREATE INDEX bySession ON items(s,at);
CREATE INDEX typedInSession ON items(s,at) WHERE kind='typed';
CREATE INDEX unfinished ON items(s,at) WHERE kind='run' AND durationMs IS NULL;
CREATE INDEX byEnd ON items(round(unixepoch(at,'subsec')*1000)+durationMs)
  WHERE kind='run' AND durationMs IS NOT NULL;
CREATE INDEX byProject ON items(p);
CREATE INDEX byTime ON items(at);
CREATE INDEX typed ON items(at) WHERE kind='typed';
CREATE VIEW entries AS SELECT
  i.n AS rowid, i.id, i.at, s.session, p.project, i.helper, s.key AS sessionKey, p.key AS projectKey,
  i.kind, i.name, i.body, i.result, i.completion, i.durationMs, i.failed, s.harness, s.title,
  (i.automated OR (coalesce(f.marked,0) AND NOT coalesce(f.human,0))) AS unattended,
  coalesce(f.human,0) AS human,
  i.answering, i.answeringAt, i.answeringStart, i.model, i.answeringProjects, i.answeringSessionKey
  FROM items i JOIN sessions s ON s.n=i.s JOIN projects p ON p.n=i.p
  LEFT JOIN flags f ON f.key=s.key AND f.harness=s.harness;
CREATE VIRTUAL TABLE words USING fts5(name,body,result,answering,tokenize='porter unicode61',content='items',content_rowid='n');
INSERT INTO words(words,rank) VALUES('secure-delete',1);
CREATE TRIGGER added AFTER INSERT ON items BEGIN
  INSERT INTO words(rowid,name,body,result,answering) VALUES(new.n,new.name,new.body,new.result,new.answering);
END;
CREATE TRIGGER gone AFTER DELETE ON items BEGIN
  INSERT INTO words(words,rowid,name,body,result,answering) VALUES('delete',old.n,old.name,old.body,old.result,old.answering);
END;
CREATE TRIGGER changed AFTER UPDATE OF name,body,result,answering ON items
  WHEN old.name IS NOT new.name OR old.body IS NOT new.body OR old.result IS NOT new.result
    OR old.answering IS NOT new.answering BEGIN
  INSERT INTO words(words,rowid,name,body,result,answering) VALUES('delete',old.n,old.name,old.body,old.result,old.answering);
  INSERT INTO words(rowid,name,body,result,answering) VALUES(new.n,new.name,new.body,new.result,new.answering);
END;`;

function open(record: string) {
  const folder = historyFolder(record);
  const path = historyFile(record);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw new Error("Expected a private history folder.");
  if (lstatSync(folder).mode & 0o077) chmodSync(folder, 0o700);
  try {
    closeSync(openSync(path, "ax", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!lstatSync(path).isFile()) throw new Error("Expected a history database.");
  if (lstatSync(path).mode & 0o077) chmodSync(path, 0o600);
  const db = new DatabaseSync(path, { timeout: 10000 });
  try {
    // A journal that is deleted, never a WAL: a session in a sandbox reads this file from a folder
    // it cannot write to, also while no service has it open. A transaction stays in memory until
    // it commits, so the file is locked only while a commit is written.
    db.exec(
      "PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_spill=OFF",
    );
    const version = () => Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version() !== VERSION) {
      db.exec("BEGIN IMMEDIATE");
      if (version() !== VERSION) {
        // No released version has an older form: fill again, and keep what was erased or left out.
        const entries = db.prepare("SELECT type FROM sqlite_schema WHERE name='entries'").get();
        if (entries) db.exec(entries.type === "view" ? "DROP VIEW entries" : "DROP TABLE entries");
        db.exec(`DROP TABLE IF EXISTS words; DROP TABLE IF EXISTS items;
          DROP TABLE IF EXISTS logs; DROP TABLE IF EXISTS pending;
          DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS projects; DROP TABLE IF EXISTS flags;
          DROP TABLE IF EXISTS waiting; DROP TABLE IF EXISTS meta;
          CREATE TABLE IF NOT EXISTS removed(id TEXT PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS limits(scope TEXT PRIMARY KEY, until TEXT);
          CREATE TABLE IF NOT EXISTS aliases(legacy TEXT PRIMARY KEY, current TEXT);
          CREATE TABLE IF NOT EXISTS helpers(child TEXT PRIMARY KEY, parent TEXT);`);
        db.exec(schema);
        db.exec(`PRAGMA user_version=${VERSION}`);
      }
      db.exec("COMMIT");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Whose turn it is to write. The service writes for as long as there are logs to read, and takes the
 * store's lock again a moment after it lets go, so a command that only waited for that lock would
 * wait in vain. A command takes this lock first; the service asks before each transaction whether
 * anyone holds it, and waits while someone does. The file stays empty.
 */
function gate(record: string, timeout: number) {
  return lockFile(join(historyFolder(record), "history.gate"), timeout);
}

function lockFile(path: string, timeout: number) {
  try {
    closeSync(openSync(path, "ax", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return new DatabaseSync(path, { timeout });
}
/** For a command that erases or redacts again: the store, with the turn to write to it. */
function openForCommand(record: string) {
  const store = open(record);
  let turn: DatabaseSync | undefined;
  try {
    turn = gate(record, 10000);
    turn.exec("BEGIN IMMEDIATE");
    store.exec("BEGIN IMMEDIATE");
  } catch (error) {
    turn?.close();
    store.close();
    throw error;
  }
  const taken = turn;
  return {
    db: store,
    [Symbol.dispose]() {
      if (store.isTransaction) store.exec("ROLLBACK");
      store.close();
      taken.close();
    },
  };
}

/** Names that no entry has any more go with the entries. */
function sweep(db: DatabaseSync) {
  db.exec(`DELETE FROM sessions WHERE NOT EXISTS (SELECT 1 FROM items WHERE s=sessions.n);
    DELETE FROM projects WHERE NOT EXISTS (SELECT 1 FROM items WHERE p=projects.n)`);
}

// Keep one removal boundary per session even after its last entry goes away.
// Logs can repeat an unchanged name with a later event or file time.
function retireTitle(db: DatabaseSync) {
  const save = db.prepare("INSERT OR REPLACE INTO limits(scope,until) VALUES(?,?)");
  const clear = db.prepare("UPDATE sessions SET title=NULL WHERE n=?");
  return (session: Record<string, unknown>) => {
    save.run(
      "title/" + session.harness + "/" + session.key,
      JSON.stringify([session.titled, hash(String(session.title))]),
    );
    clear.run(Number(session.n));
  };
}

export function forgetIds(record: string, ids: Iterable<string>) {
  if (!existsSync(historyFile(record))) return;
  using turn = openForCommand(record);
  const { db } = turn;
  const mark = db.prepare("INSERT OR IGNORE INTO removed VALUES(?)");
  // Logs need not say which message supplied a title. Retire the current
  // name even if the last entry goes away and a later scan recreates the session.
  const titled = db.prepare(
    "SELECT s.n,s.key,s.harness,s.titled,s.title FROM sessions s JOIN items i ON i.s=s.n WHERE i.id=? AND s.title IS NOT NULL",
  );
  const retire = retireTitle(db);
  const drop = db.prepare("DELETE FROM items WHERE id=?");
  const discard = db.prepare("DELETE FROM pending WHERE id=?");
  const alias = db.prepare("SELECT current FROM aliases WHERE legacy=?");
  for (const original of ids) {
    mark.run(original);
    const id = String(alias.get(original)?.current ?? original);
    mark.run(id);
    const session = titled.get(id);
    if (session) retire(session);
    drop.run(id);
    discard.run(id);
  }
  sweep(db);
  db.exec("COMMIT");
}

export function forgetHistory(
  record: string,
  what: "session" | "project" | "before" | "exclude",
  value: string,
) {
  using turn = openForCommand(record);
  const { db } = turn;
  const key = what === "before" ? "all" : (what === "session" ? "s" : "p") + hash(value);
  const until =
    what === "before" ? value : what === "project" ? new Date(Date.now() + 1).toISOString() : "~";
  db.prepare(
    "INSERT INTO limits VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET until=max(until,excluded.until)",
  ).run(key, until);
  // A helper is removed with the session that started it, at any depth.
  const family = `WITH RECURSIVE descendants(id) AS (
    SELECT ?
    UNION SELECT child FROM helpers JOIN descendants ON parent=descendants.id
  ) SELECT id FROM descendants`;
  const match = `(? OR at < ?) AND (?='all' OR projectKey=? OR sessionKey IN (${family}))`;
  const args = [Number(what === "project"), until, key, key, key];
  db.prepare("INSERT OR IGNORE INTO removed SELECT id FROM entries WHERE " + match).run(...args);
  db.prepare("INSERT OR IGNORE INTO removed SELECT id FROM pending WHERE " + match).run(...args);
  db.prepare("DELETE FROM pending WHERE " + match).run(...args);
  const { changes } = db
    .prepare(`DELETE FROM items WHERE n IN (SELECT rowid FROM entries WHERE ${match})`)
    .run(...args);
  // A reply that came from what is erased goes too, wherever the message that kept it is.
  const clear =
    "UPDATE items SET answering=NULL, answeringAt=NULL, answeringStart=NULL, model=NULL, answeringProjects=NULL, answeringSessionKey=NULL WHERE ";
  if (what === "before") {
    db.prepare(clear + "coalesce(answeringStart, answeringAt) < ?").run(until);
    const retire = retireTitle(db);
    const early = db.prepare(
      "SELECT n,key,harness,titled,title FROM sessions WHERE title IS NOT NULL AND titled < ?",
    );
    for (const session of early.iterate(until)) retire(session);
  } else if (what === "session") db.prepare(clear + `answeringSessionKey IN (${family})`).run(key);
  else db.prepare(clear + "? IN (SELECT value FROM json_each(answeringProjects))").run(key);
  if (what === "session") db.prepare("DELETE FROM flags WHERE key=?").run(key);
  sweep(db);
  db.exec("COMMIT");
  return changes;
}

async function clean(redactor: Redactor, ...values: string[]) {
  return redactor.redact(values, { readNames: false });
}

export async function redactHistory(record: string, settings: string) {
  if (!existsSync(historyFile(record))) return;
  using turn = openForCommand(record);
  const { db } = turn;
  const redactor = openRedactor({ GROVEMEMORY_CONFIG_DIR: settings });
  const again = async (table: string, id: string, keys: string[]) => {
    const next = db.prepare(
      `SELECT ${id} AS place,* FROM ${table} WHERE ${id}>? ORDER BY ${id} LIMIT 1`,
    );
    const change = db.prepare(
      `UPDATE ${table} SET ${keys.map((key) => key + "=?").join(",")} WHERE ${id}=?`,
    );
    let cursor = 0;
    for (let row = next.get(cursor); row; row = next.get(cursor)) {
      cursor = Number(row.place);
      const fields = keys.map((k) => String(row[k] ?? ""));
      const safe = await clean(redactor, ...fields);
      if (safe.some((s, i) => s !== fields[i]))
        change.run(...safe.map((value, i) => (row[keys[i]!] === null ? null : value)), cursor);
    }
  };
  await again("items", "n", ["helper", "name", "body", "result", "answering", "model"]);
  await again("sessions", "n", ["session", "title"]);
  await again("projects", "n", ["project"]);
  await again("pending", "rowid", ["result"]);
  db.exec("COMMIT");
}

export interface Scan extends Pick<LogOptions, "projects" | "withoutTerminal"> {
  record: string;
  settings: string;
  roots: string[];
  report?: (problem: `OpenCode ${string}`) => void;
  piRoot?: string;
  onUnavailable?: () => void;
  /** Actual import boundary of this feeder, including manual starts. */
  decisionsSince?: string | false;
  /** How many logs are read at once. */
  readers?: number;
  /** Only the long-lived history service holds the service lock. */
  service?: boolean;
  /** For order-independence tests: the order of paths in place of the most recently changed first. */
  order?: "recent" | "path" | "reverse";
}

/** How much text one transaction takes: what a commit writes while readers wait, and its memory. */
const TRANSACTION = 16 << 20;
/**
 * How much of the writer's time commits may take. A commit makes what was read findable, and costs
 * a write to the disk that does not get shorter when it holds less: measured at full size, four
 * times as many commits made the writer a quarter slower. So the next commit comes when twenty
 * times the last one's duration has passed, sooner on a fast disk and later on a slow one.
 */
const COMMIT_SHARE = 1 / 20;
/**
 * A background job takes half of the cores, and one reader at least: the logs are read at the
 * lowest priority, and more readers than that only wait for the one writer.
 */
export const readersFor = (cores = availableParallelism()) =>
  Math.min(6, Math.max(1, Math.floor(cores / 2)));

class Changed extends Error {}

interface Item {
  n: number;
  kind: string;
  at: string;
  s: number;
  p: number;
  log: number;
  rlog: number | null;
  open: number;
  completion: string;
}
interface LogRow {
  n: number;
  stamp: string | null;
  resume: string | null;
  /** Which harness wrote it, when its header and not its folder told. */
  reader: string | null;
}

/** The one writer. It takes what readers send and decides what the store keeps. */
class Writer {
  readonly db: DatabaseSync;
  readonly logs = new Map<string, LogRow>();
  readonly keyOf = new Map<number, string>();
  erased = new Set<string>();
  /** Logs to read again, since a session they have a title for is in the store now. */
  readonly again = new Set<number>();

  readonly #gate: DatabaseSync;
  readonly #service?: DatabaseSync;
  #seen = -1;
  readonly #sessions = new Map<string, number>();
  readonly #projects = new Map<string, number>();
  readonly #q: Record<string, StatementSync>;

  constructor(record: string, service?: boolean, decisionsSince?: string | false) {
    const db = (this.db = open(record));
    this.#gate = gate(record, 0);
    db.exec(`CREATE INDEX IF NOT EXISTS pendingTyped ON items(s,at,id,helper,automated,kind)
      WHERE kind='typed' AND helper='' AND NOT automated`);
    for (const row of db.prepare("SELECT n,path,stamp,resume,reader FROM logs").all()) {
      this.logs.set(String(row.path), {
        n: Number(row.n),
        stamp: row.stamp as string | null,
        resume: row.resume as string | null,
        reader: row.reader as string | null,
      });
      this.keyOf.set(Number(row.n), String(row.path));
    }
    const q = (sql: string) => db.prepare(sql);
    this.#q = {
      item: q(
        "SELECT n,kind,at,s,p,log,rlog,durationMs IS NULL AS open,completion FROM items WHERE id=?",
      ),
      text: q("SELECT name,body FROM items WHERE n=?"),
      removed: q("SELECT 1 FROM removed WHERE id=?"),
      replaced: q("SELECT 1 FROM aliases WHERE legacy=?"),
      pending: q("SELECT * FROM pending WHERE id=?"),
      alias: q("INSERT OR IGNORE INTO aliases VALUES(?,?)"),
      markRemoved: q("INSERT OR IGNORE INTO removed VALUES(?)"),
      discard: q("DELETE FROM pending WHERE id=?"),
      drop: q("DELETE FROM items WHERE id=? RETURNING s"),
      used: q("SELECT 1 FROM items WHERE s=? LIMIT 1"),
      vacate: q("DELETE FROM sessions WHERE n=?"),
      add: q(`INSERT INTO items(id,at,s,p,helper,kind,name,body,completion,automated,answering,
        answeringAt,answeringStart,model,answeringProjects,answeringSessionKey,log,result,
        durationMs,failed,rlog) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
      move: q(`UPDATE items SET at=?,s=?,p=?,helper=?,completion=?,automated=?,answering=?,
        answeringAt=?,answeringStart=?,model=?,answeringProjects=?,answeringSessionKey=?,log=?
        WHERE n=?`),
      reword: q("UPDATE items SET name=?,body=? WHERE n=?"),
      finish: q("UPDATE items SET result=?,durationMs=?,failed=?,rlog=? WHERE n=?"),
      had: q("SELECT result,durationMs,failed FROM items WHERE n=?"),
      from: q("UPDATE items SET rlog=? WHERE n=?"),
      save: q("INSERT OR REPLACE INTO pending VALUES(?,?,?,?,?,?,?,?)"),
      session: q("SELECT n FROM sessions WHERE key=? AND harness=?"),
      addSession: q("INSERT INTO sessions(harness,key,session) VALUES(?,?,?)"),
      waited: q("SELECT log FROM waiting WHERE key=? AND harness=?"),
      unwait: q("DELETE FROM waiting WHERE key=? AND harness=?"),
      wait: q("INSERT OR IGNORE INTO waiting VALUES(?,?,?)"),
      project: q("SELECT n FROM projects WHERE key=?"),
      addProject: q("INSERT INTO projects(key,project) VALUES(?,?)"),
      retired: q("SELECT until FROM limits WHERE scope=?"),
      titled: q("SELECT n,titled FROM sessions WHERE key=? AND harness=?"),
      rename: q("UPDATE sessions SET title=?,titled=? WHERE n=?"),
      mark: q(
        "INSERT INTO flags(key,harness,marked) VALUES(?,?,1) ON CONFLICT(key,harness) DO UPDATE SET marked=1 WHERE marked=0",
      ),
      human: q(
        "INSERT INTO flags(key,harness,human) VALUES(?,'claude-code',1) ON CONFLICT(key,harness) DO UPDATE SET human=1 WHERE human=0",
      ),

      addLog: q("INSERT INTO logs(path) VALUES(?)"),
      stale: q("UPDATE logs SET stamp=NULL,resume=NULL WHERE n=?"),
      checkpoint: q("UPDATE logs SET stamp=?,resume=?,reader=? WHERE n=?"),
      progress: q("INSERT OR REPLACE INTO meta VALUES('progress',?)"),
    };
    if (service) {
      try {
        this.#service = lockFile(serviceFile(record), 0);
        this.#service.exec("BEGIN EXCLUSIVE");
      } catch (error) {
        this.close();
        throw error;
      }
    }
    if (decisionsSince !== undefined)
      db.prepare("INSERT OR REPLACE INTO meta VALUES('decisionsSince',?)").run(
        JSON.stringify(decisionsSince),
      );
  }

  /** Starts a transaction, unless a command is waiting for its turn to write. */
  begin() {
    try {
      this.#gate.exec("BEGIN IMMEDIATE; ROLLBACK");
    } catch (error) {
      if ((error as { errcode?: number }).errcode === 5) return false;
      throw error;
    }
    this.db.exec("BEGIN IMMEDIATE");
    return true;
  }
  close() {
    this.#service?.close();
    this.#gate.close();
    this.db.close();
  }
  /** Whether another process wrote to the store since this was last asked. */
  changedOutside() {
    const now = Number(this.db.prepare("PRAGMA data_version").get()?.data_version);
    const changed = this.#seen !== now;
    this.#seen = now;
    if (changed) this.forget();
    return changed;
  }
  /** After a rollback or another process's write, nothing remembered here is sure. */
  forget() {
    this.#sessions.clear();
    this.#projects.clear();
  }
  rules() {
    return {
      limits: this.db
        .prepare("SELECT scope,until FROM limits WHERE scope NOT LIKE 'title/%' ORDER BY scope")
        .all()
        .map((row): [string, string] => [String(row.scope), String(row.until)]),
      helpers: this.db
        .prepare("SELECT child,parent FROM helpers ORDER BY child")
        .all()
        .map((row): [string, string] => [String(row.child), String(row.parent)]),
    };
  }

  log(key: string) {
    let row = this.logs.get(key);
    if (!row) {
      row = {
        n: Number(this.#q.addLog!.run(key).lastInsertRowid),
        stamp: null,
        resume: null,
        reader: null,
      };
      this.logs.set(key, row);
      this.keyOf.set(row.n, key);
    }
    return { n: row.n, key };
  }
  #lower(log: { key: string }, than: number | null) {
    return than !== null && log.key < this.keyOf.get(than)!;
  }
  #item(id: string) {
    return this.#q.item!.get(id) as unknown as Item | undefined;
  }
  #gone(id: string) {
    return this.erased.has(id) || !!this.#q.removed!.get(id);
  }

  /** What of an entry or a result has to be redacted and sent: 1 the entry's text, 2 the result's. */
  wants(ask: Ask, log: Candidate): number {
    if (this.#gone(ask.id)) return 0;
    let item = this.#item(ask.id);
    if (ask.k === "r") {
      if (item)
        return item.kind === "run" &&
          item.completion !== "omit" &&
          (item.open || this.#lower(log, item.rlog))
          ? 2
          : 0;
      const pending = this.#q.pending!.get(ask.id);
      return !pending || this.#lower(log, Number(pending.log)) ? 2 : 0;
    }
    if (this.#q.replaced!.get(ask.id)) return 0;
    if (item?.kind === "message" && ask.kind === "typed") item = undefined;
    if (!item) return ask.result ? 3 : 1;
    if (item.kind === "typed" && ask.kind !== "typed" && !log.pi)
      return log.projection && ask.kind === "message" && log.key === this.keyOf.get(item.log)
        ? 1
        : 0;
    const refresh = log.refresh && log.key === this.keyOf.get(item.log);
    return (
      (refresh || this.#lower(log, item.log) ? 1 : 0) |
      (ask.result && item.kind === "run" && (item.open || this.#lower(log, item.rlog)) ? 2 : 0)
    );
  }

  #drop(id: string) {
    const row = this.#q.drop!.get(id);
    if (row && !this.#q.used!.get(Number(row.s))) {
      this.#q.vacate!.run(Number(row.s));
      this.#sessions.clear();
    }
  }
  #session(harness: string, key: string, text: string) {
    const name = harness + key;
    let n = this.#sessions.get(name);
    if (n === undefined) {
      n = this.#q.session!.get(key, harness)?.n as number | undefined;
      if (n === undefined) {
        n = Number(this.#q.addSession!.run(harness, key, text).lastInsertRowid);
        // A title that came before its session is in a log that was read: read that log again.
        for (const row of this.#q.waited!.all(key, harness)) {
          this.#q.stale!.run(Number(row.log));
          this.again.add(Number(row.log));
          const waitingLog = this.logs.get(this.keyOf.get(Number(row.log))!);
          if (waitingLog) waitingLog.stamp = waitingLog.resume = null;
        }
        this.#q.unwait!.run(key, harness);
      }
      this.#sessions.set(name, n);
    }
    return n;
  }
  #project(key: string, text: string) {
    let n = this.#projects.get(key);
    if (n === undefined) {
      n =
        (this.#q.project!.get(key)?.n as number | undefined) ??
        Number(this.#q.addProject!.run(key, text).lastInsertRowid);
      this.#projects.set(key, n);
    }
    return n;
  }
  /** The stored result of a call: whole, or nothing for a question that the person answered. */
  #finished(completion: string, at: string, result: NonNullable<EntryOp["result"]>) {
    if (completion === "dialog" && result.answered) return undefined;
    if (result.text === undefined && completion !== "omit") throw new Changed();
    const text = completion === "omit" ? "" : result.text!;
    return {
      text,
      durationMs: Date.parse(result.at) - Date.parse(at),
      failed: Number(result.failed || (completion === "exec" && scriptFailed(text))),
    };
  }
  #result(id: string, item: Item, result: NonNullable<EntryOp["result"]>, log: LogRef) {
    if (
      item.kind !== "run" ||
      !(
        item.open ||
        this.#lower(log, item.rlog) ||
        (log.n === item.rlog && item.completion === "dialog" && result.answered)
      )
    )
      return;
    const done = this.#finished(item.completion, item.at, result);
    if (!done) {
      this.#drop(id);
      this.#q.markRemoved!.run(id);
      return;
    }
    // The index is only touched when the words change: most copies of a result are the same.
    const had = item.open ? undefined : this.#q.had!.get(item.n);
    if (
      had &&
      had.result === done.text &&
      had.durationMs === done.durationMs &&
      had.failed === done.failed
    )
      this.#q.from!.run(log.n, item.n);
    else this.#q.finish!.run(done.text, done.durationMs, done.failed, log.n, item.n);
  }

  apply(op: Op, log: LogRef) {
    const q = this.#q;
    if (op.t === "skip") {
      q.discard!.run(op.id);
      q.markRemoved!.run(op.id);
      this.#drop(op.id);
    } else if (op.t === "mark") q.mark!.run(op.s, op.harness);
    else if (op.t === "copy")
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES(?,?)").run("copy/" + op.child, op.parent);
    else if (op.t === "title") {
      const ord = `${op.ord}/${log.key}`;
      const cutoff = q.retired!.get("all");
      if (cutoff && op.ord < String(cutoff.until)) return;
      const retired = q.retired!.get("title/" + op.harness + "/" + op.s);
      if (retired) {
        const [last, digest] = JSON.parse(String(retired.until));
        if (ord <= last || hash(op.title) === digest) return;
      }
      const session = q.titled!.get(op.s, op.harness);
      if (!session && op.harness === "opencode") return;
      if (!session) q.wait!.run(op.s, op.harness, log.n);
      else if (ord >= String(session.titled ?? "")) q.rename!.run(op.title, ord, Number(session.n));
    } else if (op.t === "result") this.#orphan(op, log);
    else if (op.t === "entry") this.#entry(op, log);
  }

  #orphan(op: ResultOp, log: LogRef) {
    const item = this.#item(op.id);
    if (item) return this.#result(op.id, item, op.result, log);
    if (this.#gone(op.id)) return;
    const pending = this.#q.pending!.get(op.id);
    if (pending && !this.#lower(log, Number(pending.log))) return;
    if (op.result.text === undefined) throw new Changed();
    const { at, text, failed, answered } = op.result;
    this.#q.save!.run(op.id, at, op.s, op.p, text, Number(failed), Number(answered), log.n);
  }

  #entry(op: EntryOp, log: LogRef) {
    const q = this.#q;
    const { id } = op;
    if (op.kind === "typed" && op.legacyIds) {
      for (const old of op.legacyIds) {
        if (old === id) continue;
        q.alias!.run(old, id);
        const gone = this.#gone(old);
        this.#drop(old);
        if (gone) {
          q.markRemoved!.run(id);
          this.#drop(id);
        }
      }
    }
    if (op.excluded) return;
    if (op.harness === "claude-code" && op.kind === "typed") q.human!.run(op.s);
    if (this.#gone(id) || q.replaced!.get(id)) return;
    let item = this.#item(id);
    // Claude can report an SDK prompt as a message before identifying the person's words.
    // A recovered T3 projection can also identify a scheduled prompt
    // previously attributed to a user turn by the native log.
    if (
      (item?.kind === "message" && op.kind === "typed") ||
      (item?.kind === "typed" &&
        op.kind === "message" &&
        (op.harness === "pi-roam" || (item.log === log.n && log.projected)))
    ) {
      this.#drop(id);
      item = undefined;
    }
    if (item?.kind === "typed" && op.kind !== "typed") return;
    const { text } = op;
    if (!item) {
      if (!text) throw new Changed();
      let result = op.result;
      let rlog = log.n;
      const pending = op.kind === "run" && q.pending!.get(id);
      if (pending) {
        if (!result || this.#lower({ key: this.keyOf.get(Number(pending.log))! }, log.n)) {
          result = {
            at: String(pending.at),
            text: String(pending.result),
            failed: !!pending.failed,
            answered: !!pending.answered,
          };
          rlog = Number(pending.log);
        }
        q.discard!.run(id);
      }
      const done = result && this.#finished(op.completion, op.at, result);
      if (result && !done) return void q.markRemoved!.run(id);
      q.add!.run(
        id,
        op.at,
        this.#session(op.harness, op.s, text.session),
        this.#project(op.p, text.project),
        text.helper,
        op.kind,
        text.name,
        text.body,
        op.completion,
        Number(op.automated),
        text.answering,
        text.answeringAt,
        text.answeringStart,
        text.model,
        text.answeringProjects,
        text.answeringSessionKey,
        log.n,
        done ? done.text : null,
        done ? done.durationMs : null,
        done ? done.failed : null,
        done ? rlog : null,
      );
      return;
    }
    if (this.#lower(log, item.log) || (log.n === item.log && text)) {
      if (!text) throw new Changed();
      const s = this.#session(op.harness, op.s, text.session);
      q.move!.run(
        op.at,
        s,
        this.#project(op.p, text.project),
        text.helper,
        op.completion,
        Number(op.automated),
        text.answering,
        text.answeringAt,
        text.answeringStart,
        text.model,
        text.answeringProjects,
        text.answeringSessionKey,
        log.n,
        item.n,
      );
      const had = q.text!.get(item.n)!;
      if (had.name !== text.name || had.body !== text.body)
        q.reword!.run(text.name, text.body, item.n);
      if (s !== item.s && !q.used!.get(item.s)) {
        q.vacate!.run(item.s);
        this.#sessions.clear();
      }
      item = { ...item, at: op.at, completion: op.completion };
    }
    if (op.result) this.#result(id, item, op.result, log);
  }

  checkpoint(log: LogRef, stamp: string, resume: string | null, reader: string | null) {
    this.#q.checkpoint!.run(stamp, resume, reader, log.n);
  }
  progress(progress: Progress) {
    this.#q.progress!.run(JSON.stringify(progress));
  }
}
type LogRef = { n: number; key: string; projected?: boolean };

const checkpointReader = (kind: Job["kind"]) =>
  kind === "codex" || kind === "copilot" ? kind : null;

// Only projected prompts already in range of this native log can change
// an earlier classification. A later turn may belong to another provider.
function revision(thread: T3Thread, through: number) {
  const prompts = [];
  for (const [key, list] of thread.prompts) {
    const prior = list.filter((prompt) => prompt.at <= through);
    if (prior.length) prompts.push([key, prior]);
  }
  return through + ":" + hash(JSON.stringify([thread.title, thread.project, prompts]));
}

function checkpointTime(previous?: string | null) {
  return Number(previous?.match(/\/(\d+):[^/]+$/)?.[1] ?? 0);
}

interface Candidate {
  projection?: Job["projection"];
  refresh?: boolean;
  details?: Details;
  pi?: Job["pi"];
  path: string;
  key: string;
  stamp: string;
  modified: number;
  size: number;
  kind: Job["kind"];
  events?: string;
}

interface Listing {
  files: Set<string>;
  /** Which session started which, from the headers of the logs that changed. */
  links: [child: string, parent: string][];
  byPath: Map<string, Candidate>;
}
const stamped = (info: BigIntStats) => ({
  stamp: [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join("/"),
  modified: Number(info.mtimeMs),
  size: Number(info.size),
});
const guardOf = (path: string, at: number) => {
  const size = Math.min(at, 256);
  const buffer = Buffer.alloc(size);
  let file;
  try {
    file = openSync(path, "r");
  } catch {
    return undefined;
  }
  try {
    readSync(file, buffer, 0, size, at - size);
  } finally {
    closeSync(file);
  }
  return hash(buffer.toString("latin1"));
};

function settingsStampSync(settings: string) {
  return SETTINGS.map((name) => {
    const info = statSync(join(settings, name), { bigint: true, throwIfNoEntry: false });
    return info ? `${info.ino}/${info.size}/${info.ctimeNs}` : "";
  }).join(",");
}

/** Fills the store and keeps it current. One of these lives as long as the service. */
export class HistoryFill {
  readonly #scan: Scan;
  #writer: Writer | undefined;
  readonly #pi = new PiIndex();
  readonly #antigravity = new AntigravityIndex();
  #pool: Slot[] = [];
  #version = 0;
  #rules: Rules | undefined;
  #changed: (() => void) | undefined;
  #hear: ((slot: Slot, message: FromReader) => void) | undefined;
  #failed: ((error: unknown) => void) | undefined;
  listMs = 0;
  #passes = 0;
  #arrivals = new Set<string>();
  changed(path: string) {
    this.#arrivals.add(path);
    if (!this.#changed) return false;
    this.#changed();
    return true;
  }

  readonly #committed: (() => void) | undefined;
  constructor(scan: Scan, committed?: () => void) {
    this.#committed = committed;
    this.#scan = scan;
  }

  async close() {
    await Promise.all(this.#pool.map(({ worker }) => worker.terminate()));
    this.#pool = [];
    this.#writer?.close();
    this.#writer = undefined;
  }

  /** Every log to look at, with what tells whether it changed. */
  async #candidates(
    writer: Writer | undefined,
    signal?: AbortSignal,
    named?: string[],
  ): Promise<Listing> {
    const { roots, piRoot } = this.#scan;
    const extra = new Map(searchAgents.map((agent) => [agent.root(), agent.harness]));
    const readers = new Map<string, "codex" | "copilot">();
    const databases = new Map(
      roots.filter(isOpenCodeRoot).map((root) => [openCodeDatabase(root), root]),
    );
    // In a Pi-only home every default file log root can be absent.
    const files =
      named?.filter((path) => !databases.has(path)) ??
      (await scanLogs({ roots }, undefined, true, true, readers)
        .then(({ files }) => files)
        .catch((error) => {
          if (error.code === "ENOENT" && piRoot && existsSync(piRoot)) return [];
          throw error;
        }));
    const found: Candidate[] = [];
    for (const [path, root] of databases) {
      if (named && !named.includes(path)) continue;
      const problem = openCodeProblem(root);
      if (problem) {
        (this.#scan.report ?? console.error)(problem);
        continue;
      }
      try {
        found.push({
          path,
          key: hash(path),
          kind: "opencode",
          refresh: true,
          ...openCodeStamp(path),
        });
      } catch (error) {
        (this.#scan.report ?? console.error)(openCodeFailure(error));
      }
    }
    const brains = new Map<string, Promise<Map<string, Details>>>();
    const links: [string, string][] = [];
    async function each<T>(all: T[], work: (one: T) => Promise<void>) {
      let next = 0;
      await Promise.all(
        Array.from({ length: 32 }, async () => {
          while (next < all.length) {
            signal?.throwIfAborted();
            try {
              await work(all[next++]!);
            } catch (error) {
              if (!unavailableFolder(error) && (error as NodeJS.ErrnoException).syscall !== "open")
                throw error;
            }
          }
        }),
      );
    }
    const sessions = t3().sessions;
    // Checkpoint only hashes. Several native sessions may use one app thread.
    const projections = new Map<string, NonNullable<Job["projection"]>>();
    for (const [session, thread] of sessions) projections.set(hash(session), { session, thread });
    // A helper's log can come before its parent's, and a parent's log can be gone. So the header
    // of every changed log is read before any entry: it says which harness wrote a log that is in
    // a folder of no known kind, and which session a helper was started by.
    await each(files, async (path) => {
      const info = await stat(path, { bigint: true });
      if (!info.isFile()) return;
      const one = { path, key: hash(path), ...stamped(info) };
      const agy = conversation(path);
      if (agy) {
        const { brain, session } = agy;
        let index = brains.get(brain);
        if (!index) brains.set(brain, (index = this.#antigravity.load(brain)));
        const details = (await index).get(session) ?? { prompts: [] };
        if (details.parent) links.push(["s" + hash(session), "s" + hash(details.parent)]);
        const projection = projections.get(hash(session));
        const previous = writer?.logs.get(one.key)?.stamp;
        const metadata =
          "/" +
          hash(JSON.stringify([details.workspace, details.parent])) +
          (projection ? "/" + revision(projection.thread, checkpointTime(previous)) : "");
        found.push({
          ...one,
          kind: "antigravity",
          ...(projection && { projection }),
          details,
          refresh: !!previous && !previous.endsWith(metadata),
          stamp: one.stamp + "/" + hash(JSON.stringify(details)) + metadata,
        });
        return;
      }
      if (named && basename(path) === "workspace.yaml") {
        found.push({ ...one, kind: "copilot-title", events: join(dirname(path), "events.jsonl") });
        return;
      }
      if (named && basename(path) === "session_index.jsonl") {
        found.push({ ...one, kind: "codex-titles" });
        return;
      }
      const saved = writer?.logs.get(one.key);
      const [native, prior] = saved?.stamp?.split("/").slice(5) ?? [];
      let key = native;
      const discover =
        (sessions.size && !native) ||
        (native === "?" && saved?.stamp?.split("/")[2] !== String(one.size));
      if (!discover && saved?.stamp?.split("/").slice(0, 5).join("/") === one.stamp) {
        if (saved.reader === "codex" || saved.reader === "copilot") readers.set(path, saved.reader);
      } else if (
        discover ||
        !saved?.resume ||
        saved.stamp?.split("/").slice(0, 2).join("/") !==
          one.stamp.split("/").slice(0, 2).join("/") ||
        one.size < Number(saved.stamp?.split("/")[2])
      ) {
        const detected = await historyHeader(
          path,
          extra.get(dirname(path)) ?? extra.get(dirname(dirname(path))) ?? readers.get(path),
        ).catch(() => undefined);
        // Checkpoint only the stamp. A changed log must go through header discovery again.
        if (!detected) {
          found.push({ ...one, kind: "unreadable" });
          return;
        }
        if (detected.harness === "claude-code") {
          key =
            detected.t3 === undefined
              ? "?"
              : detected.t3 && detected.session
                ? hash(detected.session)
                : undefined;
        } else if (detected.harness === "codex" || detected.harness === "copilot") {
          const { harness, header } = detected;
          key =
            harness === "codex" && header.t3 && header.session ? hash(header.session) : undefined;
          readers.set(path, harness);
          if (header.session && header.parentSession)
            links.push(["s" + hash(header.session), "s" + hash(header.parentSession)]);
        } else {
          found.push({ ...one, kind: detected.harness });
          return;
        }
      }
      const projection = key && projections.get(key);
      const current = projection
        ? revision(projection.thread, checkpointTime(saved?.stamp))
        : undefined;
      if (key || sessions.size || native) one.stamp += "/" + (key || "-") + "/" + (current ?? "-");
      found.push({
        ...one,
        kind: readers.get(path) ?? "claude-code",
        ...(projection && { projection, refresh: prior !== current }),
      });
    });
    const titles = new Map<string, Pick<Candidate, "path" | "kind" | "events">>();
    if (!named)
      for (const root of roots)
        if (basename(root) === "sessions") {
          const path = join(dirname(root), "session_index.jsonl");
          titles.set(path, { path, kind: "codex-titles" });
        }
    if (!named)
      for (const [log, harness] of readers) {
        const path =
          harness === "codex"
            ? join(codexHome(log), "session_index.jsonl")
            : join(dirname(log), "workspace.yaml");
        if (harness === "codex") titles.set(path, { path, kind: "codex-titles" });
        else titles.set(path, { path, kind: "copilot-title", events: log });
      }
    await each([...titles.values()], async (one) => {
      const info = await stat(one.path, { bigint: true }).catch((error) => {
        if (unavailableFolder(error)) return;
        throw error;
      });
      if (info) found.push({ ...one, key: hash(one.path), ...stamped(info) });
    });
    if (!named && piRoot) {
      for (const one of await this.#pi.scan(piRoot, this.#unavailable)) {
        const previous = writer?.logs.get(one.key)?.stamp;
        const refresh = !!previous && previous.split("/").at(-1) !== one.stamp.split("/").at(-1);
        found.push({ ...one, refresh });
        for (const { session, parent } of one.pi.info.threads.values())
          if (parent) links.push(["s" + hash(session), "s" + hash(parent)]);
      }
    }
    return { files: new Set(files), links, byPath: new Map(found.map((one) => [one.path, one])) };
  }

  #unavailable = () => {
    if (this.#scan.onUnavailable) this.#scan.onUnavailable();
    else console.error(piWarning);
  };
  #listing: Listing | undefined;
  #remember(listing: Listing) {
    for (const [path, candidate] of listing.byPath) {
      this.#listing!.byPath.set(path, candidate);
      this.#listing!.files.add(path);
    }
  }

  /** Watch notifications inspect just those paths, including newly created logs. */
  async pass(signal?: AbortSignal, only?: Iterable<string>): Promise<number> {
    signal?.throwIfAborted();
    const { record } = this.#scan;
    this.#passes++;
    this.#arrivals.clear();
    if (!this.#writer && existsSync(historyFile(record)))
      this.#writer = new Writer(record, this.#scan.service, this.#scan.decisionsSince);
    const listed = performance.now();
    const listing = await this.#candidates(this.#writer, signal, only && [...only]);
    if (!only) this.listMs = performance.now() - listed;
    if (!only || !this.#listing) this.#listing = listing;
    else this.#remember(listing);
    let found = [...listing.byPath.values()];
    let { links } = listing;
    const { files } = this.#listing;
    if (!found.length && !this.#writer && !existsSync(historyFile(record))) return 0;
    const writer = (this.#writer ??= new Writer(
      record,
      this.#scan.service,
      this.#scan.decisionsSince,
    ));
    let read = 0;
    for (let round = 0; ; round++) {
      const changed = found.filter(({ key, stamp }) => writer.logs.get(key)?.stamp !== stamp);
      if (!changed.length) return read;
      if (round > 3) throw new Error("Session titles kept sending logs back to be read.");
      writer.erased = new Set(await openRecord({ GROVEMEMORY_DIR: record }).erased());
      const { db } = writer;

      if (links.length) {
        const known = new Set(writer.rules().helpers.map(([child]) => child));
        const fresh = links.filter(([child]) => !known.has(child));
        // One transaction for all of them: one each took a commit for every helper's log.
        if (fresh.length) {
          while (!writer.begin()) {
            signal?.throwIfAborted();
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          const link = db.prepare("INSERT OR IGNORE INTO helpers VALUES(?,?)");
          for (const [child, parent] of fresh) link.run(child, parent);
          db.exec("COMMIT");
        }
        links = [];
      }

      const order = this.#scan.order ?? "recent";

      changed.sort((a, b) =>
        order === "recent"
          ? b.modified - a.modified
          : order === "path"
            ? a.path.localeCompare(b.path)
            : b.path.localeCompare(a.path),
      );
      read += await this.#read(
        writer,
        changed,
        [...files].filter((path) => basename(path).startsWith("rollout-")),
        signal,
      );
      found = [];
      const again = new Set<string>();
      for (const n of writer.again) {
        const key = writer.keyOf.get(n)!;
        const row = writer.logs.get(key);
        if (row) row.stamp = row.resume = null;
        again.add(key);
      }
      writer.again.clear();
      if (again.size)
        found = [...this.#listing.byPath.values()].filter((candidate) => again.has(candidate.key));
    }
  }

  async #read(writer: Writer, changed: Candidate[], rollouts: string[], signal?: AbortSignal) {
    const { settings } = this.#scan;
    const { db } = writer;
    const queue = [...changed];
    let total = changed.filter((one) => !one.kind.includes("title")).length;
    let done = 0;
    let nextJob = 1;
    const running = new Map<number, Running>();
    /** What the open transaction holds: which jobs wrote into it, and under which settings. */
    let tx: { began: number; size: number; stamps: Set<string>; ended: Running[] } | undefined;
    const finished = Promise.withResolvers<void>();
    let failure: unknown;
    let lastCommit = 0;
    let discovering = false;
    const links = new Map<string, string>();

    const send = (slot: Slot, message: ToReader) => slot.worker.postMessage(message);
    const setRules = () => {
      this.#rules = {
        version: ++this.#version,
        pass: this.#passes,
        settings,
        ...writer.rules(),
        files: rollouts,
        projects: this.#scan.projects,
        withoutTerminal: this.#scan.withoutTerminal,
      };
    };
    const freshRules = () => {
      const now = writer.rules();
      const have = this.#rules;
      if (
        !have ||
        JSON.stringify([have.limits, have.helpers]) !== JSON.stringify([now.limits, now.helpers])
      )
        setRules();
    };
    const begin = () => {
      if (tx) return true;
      if (!writer.begin()) return false;
      tx = { began: performance.now(), size: 0, stamps: new Set(), ended: [] };
      // An erase, a redact-again or another change from outside decides before anything is written.
      if (writer.changedOutside()) freshRules();
      return true;
    };
    const rollback = () => {
      if (!tx) return;
      db.exec("ROLLBACK");

      writer.forget();
      for (const [key, row] of writer.logs)
        if (row.stamp === null && !db.prepare("SELECT 1 FROM logs WHERE n=?").get(row.n)) {
          writer.logs.delete(key);
          writer.keyOf.delete(row.n);
        }
      for (const job of tx.ended) {
        if (!job.candidate.kind.includes("title")) done--;
        queue.unshift(job.candidate);
      }
      tx = undefined;
      setRules();
    };
    const commit = () => {
      if (!tx) return;
      // What was read under other settings than those that hold now is read again.
      const now = settingsStampSync(settings);
      if ([...tx.stamps].some((stamp) => stamp !== now)) return rollback();
      const remaining = [...queue, ...[...running.values()].map((job) => job.candidate)].filter(
        (one) => !one.kind.includes("title"),
      );
      // Later passes read what sessions write meanwhile. Calling a tool is such a line, so counting
      // those would tell nearly every search that the history is incomplete.
      const left = this.#passes === 1 ? remaining.length : 0;
      const oldest = remaining.reduce((max, one) => Math.max(max, one.modified), 0);
      writer.progress({
        left,
        logs: total,
        ...(left && oldest && { since: new Date(oldest + 1).toISOString() }),
        at: new Date().toISOString(),
      });
      const began = performance.now();
      db.exec("COMMIT");
      const took = performance.now() - began;
      lastCommit = took;
      this.#committed?.();
      for (const job of tx.ended) {
        const row = writer.logs.get(job.candidate.key)!;
        if (!writer.again.has(row.n)) {
          row.stamp = job.candidate.stamp;
          row.resume = job.resume ?? null;
          row.reader = checkpointReader(job.candidate.kind);
        }
      }
      tx = undefined;
    };
    const settle = () => {
      if (
        tx &&
        !discovering &&
        (performance.now() - tx.began >= lastCommit / COMMIT_SHARE ||
          tx.size >= TRANSACTION ||
          (!queue.length && !running.size))
      )
        commit();
      if (
        failure ||
        signal?.aborted ||
        (!queue.length && !running.size && !tx && !discovering && !links.size)
      )
        finished.resolve();
    };
    const dispatch = () => {
      if (failure || signal?.aborted || discovering || links.size) return;
      const wanted = Math.min(
        this.#passes === 1 ? (this.#scan.readers ?? readersFor()) : 1,
        queue.length + running.size,
      );
      while (this.#pool.length < wanted) {
        // The package has this file and that one as `.js`.
        const reader = "history-reader" + extname(import.meta.filename);
        const worker = new Worker(join(import.meta.dirname, reader));
        const slot: Slot = { worker, version: 0 };
        // The readers outlive this pass: what they say goes to the pass that runs now.
        worker.on("message", (message: FromReader) => this.#hear?.(slot, message));
        worker.on("error", (error) => this.#failed?.(error));
        this.#pool.push(slot);
      }
      for (const slot of this.#pool) {
        if (slot.job || !queue.length) continue;
        const index = queue.findIndex(
          (one) => ![...running.values()].some((active) => active.candidate.key === one.key),
        );
        if (index < 0) break;
        const candidate = queue.splice(index, 1)[0]!;
        if (slot.version !== this.#version) {
          send(slot, { type: "rules", rules: this.#rules! });
          slot.version = this.#version;
        }
        const job: Job = {
          job: nextJob++,
          path: candidate.path,
          kind: candidate.kind,
          modified: candidate.modified,
          ...(candidate.projection && { projection: candidate.projection }),
          ...(candidate.pi && { pi: candidate.pi }),
          ...(candidate.details && { details: candidate.details }),
          ...(candidate.events && { events: candidate.events }),
        };
        // A Claude log that only grew is read on from where it was read to.
        const row = writer.logs.get(candidate.key);
        const pending = tx?.ended.findLast((job) => job.candidate.key === candidate.key);
        const resume = pending ? pending.resume : row?.resume;
        if (
          candidate.kind === "opencode" &&
          resume &&
          row?.stamp?.split("/").slice(0, 2).join("/") ===
            candidate.stamp.split("/").slice(0, 2).join("/")
        )
          job.watermark = JSON.parse(resume);
        if (candidate.kind === "claude-code" && resume && !candidate.refresh) {
          const { at, guard, dev, ino, state } = JSON.parse(resume) as Resumed;
          const [device, inode] = candidate.stamp.split("/");
          if (
            device === dev &&
            inode === ino &&
            candidate.size >= at &&
            guardOf(candidate.path, at) === guard
          )
            Object.assign(job, { start: at, resume: state });
        }
        const runs: Running = { job, candidate, version: this.#version };
        slot.job = runs;
        running.set(job.job, runs);
        send(slot, { type: "read", job });
      }
    };
    const hear = (slot: Slot, message: FromReader) => {
      const job = slot.job;
      if (!job || job.job.job !== message.job) return;
      const end = () => {
        slot.job = undefined;
        running.delete(job.job.job);
      };
      if (message.type === "skipped") {
        end();
        this.#unavailable();
        return;
      }
      if (message.type === "failed") {
        end();
        if (message.problem) {
          (this.#scan.report ?? console.error)(message.problem);
          return;
        }
        throw new Error("Could not read session history.");
      }
      if (message.type === "dropped") {
        end();
        queue.unshift(job.candidate);
        return;
      }
      if (message.version !== this.#version) {
        // The rules changed while this log was read: it is read again under those that hold.
        if (message.type === "ask") send(slot, { type: "needs", job: message.job });
        else if (message.type === "done") {
          end();
          queue.unshift(job.candidate);
        }
        return;
      }

      if (job.version === -1 && message.type !== "done") {
        if (message.type === "ask") send(slot, { type: "needs", job: message.job });
        return;
      }
      if (message.type === "ask") {
        send(slot, {
          type: "needs",
          job: message.job,
          needs: message.asks.map((ask) => writer.wants(ask, job.candidate)),
        });
      } else if (message.type === "ops") {
        const log = { ...writer.log(job.candidate.key), projected: !!job.candidate.projection };
        tx!.stamps.add(message.stamp);
        // A helper's parent that was not known before: nothing that was read without it is
        // written. The link is kept, and this log and those in flight are read again.
        for (const op of message.ops)
          if (op.t === "link" && !this.#rules!.helpers.some(([child]) => child === op.child))
            links.set(op.child, op.parent);
        if (links.size) return;
        try {
          for (const op of message.ops) {
            writer.apply(op, log);
            if (op.t === "entry" && op.text) tx!.size += op.text.body.length;
            if ((op.t === "entry" || op.t === "result") && op.result?.text)
              tx!.size += op.result.text.length;
          }
        } catch (error) {
          if (!(error instanceof Changed)) throw error;
          // What the store has changed between the question and the answer: read the log again.
          job.version = -1;
        }
      } else {
        end();
        if (job.version === -1) return void queue.unshift(job.candidate);
        const log = { ...writer.log(job.candidate.key), projected: !!job.candidate.projection };
        tx!.stamps.add(message.stamp);
        if (message.watermark) job.resume = JSON.stringify(message.watermark);
        if (message.at !== undefined && message.state) {
          const [dev = "", ino = ""] = job.candidate.stamp.split("/");
          const guard = guardOf(job.candidate.path, message.at);
          if (guard === undefined) return;
          job.resume = JSON.stringify({
            at: message.at,
            guard,
            dev,
            ino,
            state: message.state,
          } satisfies Resumed);
        }
        const { kind, projection } = job.candidate;
        if (projection && message.through !== undefined) {
          const through = Math.max(
            message.through,
            job.job.start ? checkpointTime(job.candidate.stamp) : 0,
          );
          job.candidate.stamp =
            job.candidate.stamp.slice(0, job.candidate.stamp.lastIndexOf("/") + 1) +
            revision(projection.thread, through);
        }
        if (!writer.again.has(log.n))
          writer.checkpoint(log, job.candidate.stamp, job.resume ?? null, checkpointReader(kind));
        tx!.ended.push(job);

        if (!job.candidate.kind.includes("title")) done++;
      }
    };

    // Pause dispatch during header discovery. Already busy readers can finish their batches.
    const discover = () => {
      if (discovering || !this.#arrivals.size) return;
      discovering = true;
      const paths = [...this.#arrivals];
      this.#arrivals.clear();
      void this.#candidates(writer, signal, paths)
        .then((listing) => {
          if (this.#changed !== discover) return;
          this.#remember(listing);
          for (const [child, parent] of listing.links)
            if (!this.#rules!.helpers.some(([key]) => key === child)) links.set(child, parent);
          const arrivals = [...listing.byPath.values()].sort((a, b) => a.modified - b.modified);
          for (const fresh of arrivals) {
            if (
              writer.logs.get(fresh.key)?.stamp === fresh.stamp ||
              tx?.ended.some(
                ({ candidate }) => candidate.key === fresh.key && candidate.stamp === fresh.stamp,
              ) ||
              [...running.values()].some(
                ({ candidate }) => candidate.key === fresh.key && candidate.stamp === fresh.stamp,
              )
            )
              continue;
            const queued = queue.findIndex((one) => one.key === fresh.key);
            if (queued >= 0) queue.splice(queued, 1);
            else if (!fresh.kind.includes("title")) total++;
            queue.unshift(fresh);
          }
          discovering = false;
          discover();
          drain();
        })
        .catch((error) => this.#failed?.(error));
    };
    this.#changed = discover;
    // What readers say waits here while a command has the turn to write.
    const heard: [Slot, FromReader][] = [];
    let retry: NodeJS.Timeout | undefined;
    const drain = () => {
      clearTimeout(retry);
      retry = undefined;
      try {
        while (heard.length || links.size) {
          if (links.size) {
            rollback();
            if (!writer.begin()) {
              retry = setTimeout(drain, 20);
              return;
            }
            const insert = db.prepare("INSERT OR IGNORE INTO helpers VALUES(?,?)");
            for (const [child, parent] of links) insert.run(child, parent);
            db.exec("COMMIT");
            links.clear();
            setRules();
            continue;
          }
          const [slot, message] = heard[0]!;
          if (
            message.type !== "ask" &&
            message.type !== "failed" &&
            message.type !== "dropped" &&
            !begin()
          ) {
            retry = setTimeout(drain, 20);
            return;
          }
          heard.shift();
          hear(slot, message);
        }
        settle();
        dispatch();
      } catch (error) {
        failure ??= error;
        finished.resolve();
      }
    };
    this.#hear = (slot, message) => {
      heard.push([slot, message]);
      if (!retry) drain();
    };
    this.#failed = (error) => {
      failure ??= error;
      finished.resolve();
    };
    for (const slot of this.#pool) slot.job = undefined;
    setRules();
    writer.changedOutside();
    freshRules();
    const timer = setInterval(() => {
      try {
        if (!retry) {
          settle();
          dispatch();
        }
      } catch (error) {
        failure ??= error;
        finished.resolve();
      }
    }, 250);
    const abort = () => finished.resolve();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      discover();
      dispatch();
      settle();
      await finished.promise;
    } finally {
      this.#changed = this.#hear = this.#failed = undefined;
      clearTimeout(retry);
      clearInterval(timer);
      signal?.removeEventListener("abort", abort);
    }
    if (failure || signal?.aborted) {
      // Keep only committed batches. The next pass replays interrupted logs.
      await Promise.all(this.#pool.map(({ worker }) => worker.terminate()));
      this.#pool = [];
      try {
        rollback();
      } catch {
        if (db.isTransaction) db.exec("ROLLBACK");
      }
      for (const row of writer.logs.values()) if (row.stamp === null) row.resume = null;
      if (failure) throw failure;
      signal?.throwIfAborted();
    }
    // Afterwards one reader stays for what changes.
    await Promise.all(this.#pool.splice(1).map(({ worker }) => worker.terminate()));
    return done;
  }
}
interface Slot {
  worker: Worker;
  job?: Running | undefined;
  version: number;
}
interface Running {
  job: Job;
  candidate: Candidate;
  version: number;
  resume?: string;
}
interface Resumed {
  at: number;
  guard: string;
  dev: string;
  ino: string;
  state: ReaderState;
}

/** One pass over the logs, with readers that end with it. */
export async function scanHistory(scan: Scan, signal?: AbortSignal) {
  const fill = new HistoryFill(scan);
  try {
    return await fill.pass(signal);
  } finally {
    await fill.close();
  }
}

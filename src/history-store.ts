import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { visitClaude } from "./claude-entries.ts";
import { codexHome, codexPart, codexTitles } from "./codex-entries.ts";
import { copilotPart, titleOf } from "./copilot-entries.ts";
import { HistoryProjects, keptResult, memoryCall, scriptFailed, visit } from "./history.ts";
import { switches } from "./connect.ts";
import { findFormats, type Found } from "./formats.ts";
import { historyHeader, type LogOptions, scanLogs, lines, unavailableFolder } from "./logs.ts";
import { notMine } from "./not-mine.ts";
import { openRecord, openRedactor } from "./open.ts";
import type { Redactor } from "./redact.ts";

export const historyFolder = (record: string) => resolve(record) + ".sessions";
export const historyFile = (record: string) => join(historyFolder(record), "history.sqlite");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// The index has positions, the entries table has the only copy of the text.
const schema = `
CREATE TABLE logs(path TEXT PRIMARY KEY, stamp TEXT, reader TEXT);
CREATE TABLE IF NOT EXISTS removed(id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS limits(scope TEXT PRIMARY KEY, until TEXT);
CREATE TABLE pending(
  id TEXT PRIMARY KEY, at TEXT, sessionKey TEXT, projectKey TEXT,
  result TEXT, failed INTEGER, answered INTEGER
);
CREATE TABLE entries(
  id TEXT UNIQUE, at TEXT, session TEXT, project TEXT, helper TEXT,
  sessionKey TEXT, projectKey TEXT, kind TEXT, name TEXT, body TEXT, result TEXT,
  completion TEXT, durationMs INTEGER, failed INTEGER,
  harness TEXT NOT NULL, title TEXT, unattended INTEGER NOT NULL, human INTEGER NOT NULL,
  answering TEXT, answeringAt TEXT, answeringStart TEXT, model TEXT, answeringProjects TEXT, answeringSessionKey TEXT
);
CREATE INDEX bySession ON entries(sessionKey,harness);
CREATE VIRTUAL TABLE words USING fts5(name,body,result,content='entries');
INSERT INTO words(words,rank) VALUES('secure-delete',1);
CREATE TRIGGER added AFTER INSERT ON entries BEGIN
  INSERT INTO words(rowid,name,body,result) VALUES(new.rowid,new.name,new.body,new.result);
END;
CREATE TRIGGER gone AFTER DELETE ON entries BEGIN
  INSERT INTO words(words,rowid,name,body,result) VALUES('delete',old.rowid,old.name,old.body,old.result);
END;
CREATE TRIGGER changed AFTER UPDATE OF name,body,result ON entries BEGIN
  INSERT INTO words(words,rowid,name,body,result) VALUES('delete',old.rowid,old.name,old.body,old.result);
  INSERT INTO words(rowid,name,body,result) VALUES(new.rowid,new.name,new.body,new.result);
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
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA temp_store=MEMORY");
    const ready = db.prepare(
      "SELECT 1 FROM pragma_table_info('entries') WHERE name='answeringStart'",
    );
    if (!ready.get()) {
      db.exec("BEGIN IMMEDIATE");
      if (!ready.get()) {
        // Rebuild the unreleased cache, preserving all erasures, aliases and limits.
        db.exec(
          "DROP TABLE IF EXISTS entries; DROP TABLE IF EXISTS words; DROP TABLE IF EXISTS logs; DROP TABLE IF EXISTS pending",
        );
        db.exec(schema);
      }
      db.exec("COMMIT");
    }
    db.exec("CREATE TABLE IF NOT EXISTS aliases(legacy TEXT PRIMARY KEY, current TEXT)");
    db.exec("CREATE TABLE IF NOT EXISTS helpers(child TEXT PRIMARY KEY, parent TEXT)");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function forgetIds(record: string, ids: Iterable<string>) {
  if (!existsSync(historyFile(record))) return;
  using db = open(record);
  db.exec("BEGIN IMMEDIATE");
  const mark = db.prepare("INSERT OR IGNORE INTO removed VALUES(?)");
  const drop = db.prepare("DELETE FROM entries WHERE id=?");
  const discard = db.prepare("DELETE FROM pending WHERE id=?");
  const alias = db.prepare("SELECT current FROM aliases WHERE legacy=?");
  for (const original of ids) {
    mark.run(original);
    const id = String(alias.get(original)?.current ?? original);
    mark.run(id);
    drop.run(id);
    discard.run(id);
  }
  db.exec("COMMIT");
}

export function forgetHistory(
  record: string,
  what: "session" | "project" | "before" | "exclude",
  value: string,
) {
  using db = open(record);
  db.exec("BEGIN IMMEDIATE");
  const key = what === "before" ? "all" : (what === "session" ? "s" : "p") + hash(value);
  const until =
    what === "before" ? value : what === "project" ? new Date(Date.now() + 1).toISOString() : "~";
  db.prepare(
    "INSERT INTO limits VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET until=max(until,excluded.until)",
  ).run(key, until);
  const family = `WITH RECURSIVE descendants(id) AS (
    SELECT ?
    UNION SELECT child FROM helpers JOIN descendants ON parent=descendants.id
  ) SELECT id FROM descendants`;
  const match = `(? OR at < ?) AND (?='all' OR projectKey=? OR sessionKey IN (${family}))`;
  const args = [Number(what === "project"), until, key, key, key];
  db.prepare("INSERT OR IGNORE INTO removed SELECT id FROM entries WHERE " + match).run(...args);
  db.prepare("INSERT OR IGNORE INTO removed SELECT id FROM pending WHERE " + match).run(...args);
  db.prepare("DELETE FROM pending WHERE " + match).run(...args);
  const { changes } = db.prepare("DELETE FROM entries WHERE " + match).run(...args);
  const clear =
    "UPDATE entries SET answering=NULL, answeringAt=NULL, answeringStart=NULL, model=NULL, answeringProjects=NULL, answeringSessionKey=NULL WHERE ";
  if (what === "before") db.prepare(clear + "coalesce(answeringStart, answeringAt) < ?").run(until);
  else if (what === "session") db.prepare(clear + `answeringSessionKey IN (${family})`).run(key);
  else db.prepare(clear + "? IN (SELECT value FROM json_each(answeringProjects))").run(key);
  db.exec("COMMIT");
  return changes;
}

async function clean(redactor: Redactor, ...values: string[]) {
  return redactor.redact(values, { readNames: false });
}

export async function redactHistory(record: string, settings: string) {
  if (!existsSync(historyFile(record))) return;
  using db = open(record);
  db.exec("BEGIN IMMEDIATE");
  const redactor = openRedactor({ GROVEMEMORY_CONFIG_DIR: settings });
  const next = db.prepare("SELECT rowid,* FROM entries WHERE rowid>? ORDER BY rowid LIMIT 1");
  const change = db.prepare(
    "UPDATE entries SET session=?,project=?,helper=?,name=?,body=?,result=?,title=?,answering=?,model=? WHERE rowid=?",
  );
  const keys = [
    "session",
    "project",
    "helper",
    "name",
    "body",
    "result",
    "title",
    "answering",
    "model",
  ];
  let cursor = 0;
  for (let row = next.get(cursor); row; row = next.get(cursor)) {
    cursor = Number(row.rowid);
    const fields = keys.map((k) => String(row[k] ?? ""));
    const safe = await clean(redactor, ...fields);
    if (safe.some((s, i) => s !== fields[i]))
      change.run(...safe.map((value, i) => (row[keys[i]!] === null ? null : value)), cursor);
  }
  const pending = db.prepare(
    "SELECT rowid,result FROM pending WHERE rowid>? ORDER BY rowid LIMIT 1",
  );
  const update = db.prepare("UPDATE pending SET result=? WHERE rowid=?");
  cursor = 0;
  for (let row = pending.get(cursor); row; row = pending.get(cursor)) {
    cursor = Number(row.rowid);
    const [safe] = await clean(redactor, String(row.result));
    if (safe !== row.result) update.run(safe!, cursor);
  }
  db.exec("COMMIT");
}

// Check keys and values before any escaping can split a private value.
function inputFields(
  input: unknown,
  values: string[],
  formats: Map<number, Found[]>,
  label?: string,
) {
  if (input && typeof input === "object") {
    for (const [key, value] of Object.entries(input)) {
      if (Array.isArray(input)) inputFields(value, values, formats);
      else {
        values.push(key);
        inputFields(value, values, formats, key);
      }
    }
  } else if (input !== undefined) {
    const text = String(input);
    if (label) {
      // Keep standalone checks (including bare digests). A secret identified
      // by its label covers the argument even if it contains punctuation.
      const prefix = label + ": ";
      if (
        findFormats(prefix + text.trimStart()).some(
          (hit) => hit.type === "secret" && hit.start === prefix.length,
        )
      )
        formats.set(values.length, [{ type: "secret", start: 0, end: text.length }]);
    }
    values.push(text);
  }
}

export interface Scan extends Pick<LogOptions, "projects" | "withoutTerminal"> {
  record: string;
  settings: string;
  roots: string[];
}

export async function scanHistory(
  { record, settings, roots, ...options }: Scan,
  signal?: AbortSignal,
) {
  const readers = new Map<string, "codex" | "copilot">();
  const { files } = await scanLogs({ roots }, undefined, true, true, readers);
  if (!files.length && !existsSync(historyFile(record))) return 0;
  using db = open(record);
  const alias = db.prepare("INSERT OR IGNORE INTO aliases VALUES(?,?)");
  const replaced = db.prepare("SELECT 1 FROM aliases WHERE legacy=?");
  const removed = db.prepare("SELECT 1 FROM removed WHERE id=?");
  const drop = db.prepare("DELETE FROM entries WHERE id=?");
  const dropMessage = db.prepare("DELETE FROM entries WHERE id=? AND kind='message'");
  const logged = db.prepare("SELECT stamp,reader FROM logs WHERE path=?");
  const checkpoint = db.prepare("INSERT OR REPLACE INTO logs VALUES(?,?,?)");
  const present = db.prepare(
    "SELECT 1 FROM entries WHERE id=? UNION ALL SELECT 1 FROM removed WHERE id=?",
  );
  const link = db.prepare("INSERT OR IGNORE INTO helpers VALUES(?,?)");
  const parents = db.prepare(`WITH RECURSIVE ancestors(id) AS (
    SELECT parent FROM helpers WHERE child=?
    UNION SELECT parent FROM helpers JOIN ancestors ON child=ancestors.id
  ) SELECT id FROM ancestors`);
  const denied = db.prepare("SELECT 1 FROM limits WHERE scope IN ('all',?,?) AND until>?");
  const add = db.prepare(
    "INSERT INTO entries(id,at,session,project,helper,sessionKey,projectKey,kind,name,body,completion,harness,title,unattended,human,answering,answeringAt,answeringStart,model,answeringProjects,answeringSessionKey) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const call = db.prepare(
    "SELECT at,completion FROM entries WHERE id=? AND kind='run' AND durationMs IS NULL",
  );
  const finish = db.prepare("UPDATE entries SET result=?,durationMs=?,failed=? WHERE id=?");
  const pending = db.prepare("SELECT * FROM pending WHERE id=?");
  const save = db.prepare("INSERT OR IGNORE INTO pending VALUES(?,?,?,?,?,?,?)");
  const discard = db.prepare("DELETE FROM pending WHERE id=?");
  const markRemoved = db.prepare("INSERT OR IGNORE INTO removed VALUES(?)");
  function suppressCall(id: string) {
    discard.run(id);
    markRemoved.run(id);
  }
  function complete(
    id: string,
    at: string,
    completion: string,
    end: string,
    text: string,
    failed: number,
    answered: boolean,
  ) {
    if (completion === "dialog" && answered) {
      db.prepare("DELETE FROM entries WHERE id=?").run(id);
      markRemoved.run(id);
    } else {
      if (completion === "exec" && scriptFailed(text)) failed = 1;
      finish.run(completion === "omit" ? "" : text, Date.parse(end) - Date.parse(at), failed, id);
    }
  }
  let erased: Set<string> | undefined;
  const scripted = await notMine(settings);
  const switchStamp = async () =>
    stat(join(settings, "switches"), { bigint: true }).then(
      (info) => String(info.ctimeNs),
      (error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      },
    );
  const state = db.prepare(
    "SELECT title,unattended,human FROM entries WHERE sessionKey=? AND harness=? LIMIT 1",
  );
  const rename = db.prepare(
    "UPDATE entries SET title=? WHERE sessionKey=? AND harness=? AND title IS NOT ?",
  );
  const mark = db.prepare(
    "UPDATE entries SET unattended=1 WHERE sessionKey=? AND harness=? AND human=0 AND unattended=0",
  );
  const interactive = db.prepare(
    "UPDATE entries SET unattended=0,human=1 WHERE sessionKey=? AND harness='claude-code' AND human=0",
  );
  // A title or automation marker may precede even the first entry in another file.
  const titles = new Map<string, string>();
  const unattended = new Set<string>();
  const indexes = new Set(
    roots
      .filter((root) => basename(root) === "sessions")
      .map((root) => join(dirname(root), "session_index.jsonl")),
  );
  const workspaces = new Map<string, string>();
  const invalidate = db.prepare("DELETE FROM logs WHERE path=?");
  // A leaf may sort before its parent. Keep only hashes so the links survive
  // log deletion and never retain a session name that redaction would remove.
  async function checkpointFor(path: string, optional = false) {
    signal?.throwIfAborted();
    const key = hash(path);
    const info = await stat(path, { bigint: true }).catch((error) => {
      if (optional && unavailableFolder(error)) return;
      throw error;
    });
    if (!info) return;
    const modified = Number(info.mtimeMs);
    const stamp = [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join("/");
    const saved = logged.get(key);
    if (saved?.stamp !== stamp) return { path, key, stamp, modified };
    if (saved.reader === "codex" || saved.reader === "copilot") readers.set(path, saved.reader);
  }
  const changed: { path: string; key: string; stamp: string; modified: number }[] = [];
  for (const path of files) {
    const file = await checkpointFor(path);
    if (!file) continue;
    changed.push(file);
    const detected = await historyHeader(path, readers.get(path));
    if (!detected) continue;
    const { harness, header } = detected;
    readers.set(path, harness);
    if (header.session && header.parentSession)
      link.run("s" + hash(header.session), "s" + hash(header.parentSession));
  }
  for (const [path, harness] of readers) {
    if (harness === "codex") indexes.add(join(codexHome(path), "session_index.jsonl"));
    if (harness === "copilot") workspaces.set(join(dirname(path), "workspace.yaml"), path);
  }
  // Importing a new session can invalidate an unchanged title file.
  async function* sources() {
    for (const file of changed) if (!indexes.has(file.path)) yield file;
    for (const path of [...indexes, ...workspaces.keys()]) {
      const file = await checkpointFor(path, true);
      if (file) yield file;
    }
  }
  let snapshot:
    | {
        version: string;
        controls: Awaited<ReturnType<typeof switches>>;
        switched: Map<string, string>;
      }
    | undefined;
  for await (const { path, key, stamp, modified } of sources()) {
    const index = indexes.has(path);
    const events = workspaces.get(path);
    signal?.throwIfAborted();
    erased ??= new Set(await openRecord({ GROVEMEMORY_DIR: record }).erased());
    const version = await switchStamp();
    if (snapshot?.version !== version) {
      const controls = await switches(settings);
      const switched = new Map<string, string>();
      for (const id of controls.ids()) switched.set("s" + hash(id), id);
      snapshot = { version, controls, switched };
    }
    const {
      controls: { allows },
      switched,
    } = snapshot;
    let redactor: Redactor;
    let left = 0;

    function begin() {
      if (db.isTransaction) return;
      db.exec("BEGIN IMMEDIATE");
      left = 128;
      redactor = openRedactor({ GROVEMEMORY_CONFIG_DIR: settings });
    }
    async function commit() {
      signal?.throwIfAborted();
      if (version !== (await switchStamp()))
        throw new Error("Session switches changed during the scan.");
      db.exec("COMMIT");
    }
    const end = async () => {
      if (!--left) await commit();
    };
    // Copied Copilot events can belong to another session. Follow the event's
    // own lineage and stop at repeated ids in malformed logs.
    let current: string | undefined;
    let ancestors: string[] = [];
    function lineage(session: string) {
      if (current !== session) {
        current = session;
        ancestors = parents.all("s" + hash(session)).map((row) => String(row.id));
      }
      return ancestors;
    }
    function allowed(session: string, time: number, through?: number) {
      if (!allows(session, time, through)) return false;
      for (const key of lineage(session)) {
        const id = switched.get(key);
        if (id && !allows(id, time, through)) return false;
      }
      return true;
    }
    function limited(session: string, s: string, p: string, at: string) {
      if (denied.get(s, p, at)) return true;
      for (const key of lineage(session)) if (denied.get(key, p, at)) return true;
      return false;
    }
    const fallback = new HistoryProjects();
    async function title(session: string, harness: string, value: string, at = NaN) {
      // Claude rows have already passed the switch check at their own timestamp.
      if (harness !== "claude-code" && !allowed(session, Number.isFinite(at) ? at : Infinity))
        return;
      if (!Number.isFinite(at) && (index || events) && !allowed(session, modified)) return;
      const s = "s" + hash(session);
      begin();
      if (state.get(s, harness)) {
        const [safe] = await clean(redactor, value);
        rename.run(safe!, s, harness, safe!);
      } else if (harness === "claude-code") titles.set(s, value);
      await end();
    }
    if (index || events) {
      if (index) {
        for await (const row of codexTitles(dirname(path))) {
          signal?.throwIfAborted();
          await title(row.session, "codex", row.title, row.at);
        }
      } else if (events) {
        const name = await titleOf(dirname(path));
        if (name !== undefined) {
          for await (const { line } of lines(events, 0)) {
            let row;
            try {
              row = JSON.parse(line);
            } catch {
              continue;
            }
            if (row?.type !== "session.start") continue;
            if (typeof row.data?.sessionId === "string")
              await title(row.data.sessionId, "copilot", name);
            break;
          }
        }
      }
      begin();
      checkpoint.run(key, stamp, null);
      await commit();
      continue;
    }
    const sink: Parameters<typeof visitClaude>[2] = {
      historyStore: true,
      fallback,
      signal,
      title(session, value) {
        return title(session, "claude-code", value);
      },
      async mark(session) {
        const key = "s" + hash(session);
        if (unattended.has(key)) return;
        begin();
        if (!mark.run(key, "claude-code").changes && !state.get(key, "claude-code"))
          unattended.add(key);
        await end();
      },
      unattended: (session) =>
        unattended.has("s" + hash(session)) ||
        !!state.get("s" + hash(session), "claude-code")?.unattended,
      async skippedCall(id) {
        begin();
        suppressCall(id);
        await end();
      },
      async entry(entry, location) {
        if (location && !entry.project && options.projects?.[entry.session] === undefined)
          entry.project = await fallback.resolve(entry.session, location);
        begin();
        const { id, at, session, project = "", helper = "" } = entry;
        const s = "s" + hash(session),
          p = "p" + hash(project);
        if (entry.kind === "typed" && entry.legacyIds) {
          for (const old of entry.legacyIds) {
            if (old === id) continue;
            alias.run(old, id);
            drop.run(old);
            if (erased!.has(old) || removed.get(old)) {
              markRemoved.run(id);
              drop.run(id);
            }
          }
        }
        const excluded = limited(session, s, p, at) || !allowed(session, Date.parse(at));
        if (
          !excluded &&
          entry.harness === "claude-code" &&
          entry.kind === "typed" &&
          !state.get(s, entry.harness)?.human
        )
          interactive.run(s);
        if (!excluded && entry.harness === "copilot" && entry.unattended)
          mark.run(s, entry.harness);
        // Claude can report an SDK prompt as a message before identifying the person's words.
        if (entry.kind === "typed" && !excluded) dropMessage.run(id);
        if (entry.kind === "run" && excluded) {
          // A late result can fall after the cutoff even when its call cannot.
          suppressCall(id);
        } else if (!erased!.has(id) && !present.get(id, id) && !excluded && !replaced.get(id)) {
          const run = entry.kind === "run" ? entry : undefined;
          const previous = state.get(s, entry.harness);
          // If a new session appears after its title file was checkpointed,
          // revisit that file even if the worker stops before reaching it.
          if (!previous && entry.harness === "codex")
            for (const index of indexes) invalidate.run(hash(index));
          if (!previous && entry.harness === "copilot")
            invalidate.run(hash(join(dirname(path), "workspace.yaml")));
          const typed = entry.kind === "typed" ? entry : undefined;
          const reply =
            typed?.answeringAt && limited(session, s, p, typed.answeringAt) ? undefined : typed;
          const human = entry.harness === "claude-code" && (!!typed || !!previous?.human);
          const automated =
            entry.unattended ||
            (entry.harness === "copilot" && previous?.unattended) ||
            (entry.harness === "claude-code" &&
              !human &&
              (unattended.has(s) || !!previous?.unattended));
          const values = [
            session,
            project,
            helper,
            run?.name ?? "",
            reply?.answering ?? "",
            reply?.model ?? "",
          ];
          const formats = new Map<number, Found[]>();
          if (entry.kind === "run") inputFields(entry.input, values, formats);
          else values.push(entry.text);
          const [sid, place, agent, name, answering, model, ...body] = await redactor.redact(
            values,
            {
              readNames: false,
              formats,
            },
          );
          const completion =
            run && memoryCall(run.name, run.input, run.harness)
              ? "omit"
              : run?.name === "AskUserQuestion"
                ? "dialog"
                : run?.harness === "codex" && run.name === "exec"
                  ? "exec"
                  : "keep";
          const earlyTitle = entry.harness === "claude-code" ? titles.get(s) : undefined;
          const currentTitle =
            earlyTitle === undefined ? previous?.title : (await clean(redactor, earlyTitle))[0];
          if (earlyTitle !== undefined) titles.delete(s);
          if (entry.harness === "claude-code") unattended.delete(s);
          add.run(
            id,
            at,
            sid!,
            place!,
            agent!,
            s,
            p,
            entry.kind,
            name!,
            body.join("\n"),
            completion,
            entry.harness,
            currentTitle ?? null,
            Number(!!automated),
            Number(human),
            answering || null,
            reply?.answeringAt ?? null,
            reply && location?.answeringStart !== undefined
              ? new Date(location.answeringStart).toISOString()
              : null,
            model || null,
            reply && location?.answeringProjects
              ? JSON.stringify(location.answeringProjects.map((project) => "p" + hash(project)))
              : null,
            reply?.answering && location?.answeringSession
              ? "s" + hash(location.answeringSession)
              : null,
          );
          const earlier = run && pending.get(id);
          if (earlier) {
            complete(
              id,
              at,
              completion,
              String(earlier.at),
              String(earlier.result),
              Number(earlier.failed),
              Boolean(earlier.answered),
            );
            discard.run(id);
          }
        }
        await end();
      },
      async result(id, result, location) {
        if (location && !result.project && options.projects?.[result.session] === undefined)
          result.project = await fallback.resolve(result.session, location);
        if (!allowed(result.session, Date.parse(result.at))) return;
        begin();
        const run = call.get(id);
        const s = "s" + hash(result.session);
        const p = "p" + hash(result.project ?? "");
        if (
          !limited(result.session, s, p, result.at) &&
          (run || (!erased!.has(id) && !present.get(id, id) && !pending.get(id)))
        ) {
          const [text = ""] = run?.completion === "omit" ? [] : await clean(redactor, result.text);
          const kept = keptResult(text);
          if (run)
            complete(
              id,
              String(run.at),
              String(run.completion),
              result.at,
              kept,
              Number(result.failed),
              !!result.answered,
            );
          else
            save.run(id, result.at, s, p, kept, Number(result.failed), Number(!!result.answered));
        }
        await end();
      },
    };
    const filters = {
      ...options,
      notMine: scripted,
      allows: allowed,
      acceptsContext(session: string, project: string | undefined, at: string) {
        const time = new Date(at);
        return !limited(
          session,
          "s" + hash(session),
          "p" + hash(project ?? ""),
          Number.isFinite(time.getTime()) ? time.toISOString() : "",
        );
      },
    };
    const harness = readers.get(path);
    if (harness) {
      const part = harness === "codex" ? codexPart(path, sink) : copilotPart(path, sink);
      // A new or truncated log may have gained its header since the first pass.
      function onHelper(session: string, parent: string) {
        link.run("s" + hash(session), "s" + hash(parent));
      }
      await visit(
        [{ ...part, history: { ...part.history, onHelper, files } }],
        filters,
        harness,
        sink,
      );
    } else await visitClaude([path], filters, sink);
    begin();
    checkpoint.run(key, stamp, harness ?? null);
    await commit();
  }
  return changed.length;
}

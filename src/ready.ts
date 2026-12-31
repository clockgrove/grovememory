/**
 * What the hook gives a session at its start, kept ready in `holding.db` beside the items, so that it
 * need not read the record. It is made of the record alone and can be deleted at any time.
 *
 * Whoever writes an item that can change it says so there first, in `pending`, and makes it again
 * afterwards. So a reader knows what it does not have yet, and leaves out each decision that such an
 * item may have ended. When a process stops between the two, its line in `pending` stays, and the next
 * reader has it made again.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { type DecisionEntry, decisionIds, listedOnward } from "./answers.ts";
import { shortIds } from "./ids.ts";
import { agreed } from "./doubt.ts";
import { kindOf } from "./failure.ts";
import { pastInput } from "./past-input.ts";
import { Id, type Item } from "./items.ts";
import { isLive, isWhole, readingsOf } from "./readings.ts";
import type { MemoryRecord } from "./record.ts";
import { LocalFolder, privateWrites } from "./storage.ts";

/** Every file of this code that one is made of: itself and what it imports, and what those do. */
function filesFrom(path: string, found = new Map<string, string>()) {
  if (found.has(path)) return found;
  const code = readFileSync(path, "utf8");
  found.set(path, code);
  for (const [, from = ""] of code.matchAll(/^(?:import(?! type)|export|\}) .*?"(\.[^"]+)";$/gm))
    filesFrom(join(dirname(path), from), found);
  return found;
}
/** A number for the code that makes the file. With any other code, all is made again. */
const PRODUCER = (() => {
  const hash = createHash("sha256");
  for (const code of filesFrom(import.meta.filename).values()) hash.update(code);
  return hash.digest().readUInt32BE() >>> 1 || 1; // SQLite takes 31 bits, and a new file has 0
})();
// Raise when the tables change, including changes to the meaning of stored values.
const FORM = 3;
const TABLES = `
  CREATE TABLE past (data TEXT, stamps TEXT, digest TEXT);
  CREATE TABLE made (version TEXT, renamed TEXT);
  CREATE TABLE entry (place TEXT, since TEXT, until TEXT, kept TEXT);
  CREATE INDEX of_place ON entry (place);
  CREATE TABLE message (id TEXT PRIMARY KEY, matters INTEGER) WITHOUT ROWID;
  CREATE TABLE pending (n INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT, pid INTEGER, touches TEXT);
  PRAGMA application_id = ${PRODUCER};
  PRAGMA user_version = ${FORM};`;
// A colon cannot occur in an item id. Use a separate boolean for ordinary news
// so a message that gives way on overflow can still appear when there is room.
const newsKey = (id: string) => `news:${id}`;

/** How long one waits for another that writes, in milliseconds. */
const PATIENCE = 5_000;

/** A decision on the list, without what only a history shows. */
export interface Kept {
  comparison?: {
    message: string;
    lowStakes?: boolean;
    prior?: string[];
    origins: { session: string; saidAt: string }[];
    protected?: "holdsBack" | "until" | "due" | "owner" | undefined;
    changes: string[];
    reading?: "unread" | "unclear" | undefined;
  };
  entry: DecisionEntry;
  short: string;
  /** The items that can end it or change its text when they are changed, or named by a new one. */
  covers: string[];
}
type Pending = { n: number; item: string; pid: number; touches: string };

const placesOf = ({ appliesTo }: DecisionEntry) =>
  Array.isArray(appliesTo) ? appliesTo.map((project) => `for ${project}`) : [appliesTo];

/** What an item can end or change, by id. Undefined when what holds does not come from its kind. */
function touchedBy(item: Item): string[] | undefined {
  if (item.kind === "addition") return [];
  if (item.kind === "decision")
    return item.does.flatMap(({ to, checked }) => (agreed(checked) === "no" ? [] : [to]));
  if (item.kind === "evidence")
    return item.shows.flatMap(({ decision, became }) => (became === "happened" ? [decision] : []));
  if (item.kind === "correction" || item.kind === "wording") return [item.of];
  if (item.kind === "retraction") return [item.item];
  // What the first reading of its message gave counts no more.
  if (item.kind === "reading")
    return isWhole(item) || (item.first && !isLive(item)) ? [item.message] : [];
  return item.kind === "events" || item.kind === "access" ? [] : undefined;
}

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// Each batch binds its inputs to the files they came from, including files
// with no search data. Neither message bodies nor spending are needed.
function digest(data: string, stamps: string) {
  return createHash("sha256").update(data).update("\0").update(stamps).digest("hex");
}

function snapshot(record: MemoryRecord, items: Item[]) {
  if (!items.length || record.skippedItems().length) return;
  const stamps = [];
  for (const item of items) {
    const stamp = record.stampOf(item);
    if (!stamp) return;
    stamps.push(stamp);
  }
  const data = JSON.stringify(
    items.map((item) => {
      if (item.kind === "spending" || item.kind === "note") return null;
      if (item.kind === "extract") return { ...item, text: "" };
      if (item.kind === "message") return { ...item, text: "", answering: item.answering && " " };
      return item;
    }),
  );
  const files = stamps.join("");
  return { data, stamps: files, sum: digest(data, files) };
}

const current = (db: DatabaseSync) =>
  db.prepare("PRAGMA user_version").get()?.user_version === FORM &&
  db.prepare("PRAGMA application_id").get()?.application_id === PRODUCER;

export interface PreparedPast {
  input: ReturnType<typeof pastInput>;
  directories: string;
  copies: NonNullable<ReturnType<typeof snapshot>>[];
  last: string;
}

export class Ready {
  readonly #file: string;
  #isAsked = false;
  #going: Promise<void> | undefined;

  constructor(folder: string) {
    this.#file = join(folder, "holding.db");
  }

  #days() {
    return readdirSync(join(dirname(this.#file), "items"), { withFileTypes: true })
      .filter((day) => day.isDirectory() && /^\d{4}-\d\d-\d\d$/.test(day.name))
      .map((day) => day.name)
      .sort();
  }

  // Between verification and use in this call, catch further publications.
  // LocalFolder links, renames or unlinks a file for every record change.
  #directories() {
    const root = join(dirname(this.#file), "items");
    return this.#days()
      .map((day) => {
        const dir = lstatSync(join(root, day), { bigint: true });
        return day + ":" + dir.dev + ":" + dir.ino + ":" + dir.ctimeNs;
      })
      .join("\n");
  }

  // Same order as MemoryRecord.items. Ignore stray paths as the record does.
  *#paths() {
    const root = dirname(this.#file);
    for (const day of this.#days()) {
      const path = `items/${day}`;
      for (const name of readdirSync(join(root, path)).sort()) {
        if (!name.endsWith(".md") || !Id.safeParse(name.slice(0, -3)).success) continue;
        yield `${path}/${name}`;
      }
    }
  }

  #matches(expected: string) {
    const folder = new LocalFolder(dirname(this.#file));
    let offset = 0;
    for (const path of this.#paths()) {
      const stamp = folder.stamp(path);
      if (!stamp || !expected.startsWith(stamp, offset)) return false;
      offset += stamp.length;
    }
    return offset === expected.length;
  }

  #save(db: DatabaseSync, copy: ReturnType<typeof snapshot>) {
    db.exec("DELETE FROM past");
    if (copy) this.#append(db, copy);
  }

  #append(db: DatabaseSync, copy: NonNullable<ReturnType<typeof snapshot>>) {
    db.prepare("INSERT INTO past VALUES (?,?,?)").run(copy.data, copy.stamps, copy.sum);
  }

  #batches(prepared?: PreparedPast) {
    using db = new DatabaseSync(this.#file, { readOnly: true, timeout: PATIENCE });
    if (!current(db)) return;
    const kept = new Map<string, { stamp: string; item: Item | null }>();

    const rows = db.prepare("SELECT * FROM past ORDER BY rowid").all();
    const last = rows.at(-1)?.digest;
    if (typeof last !== "string") return;
    const copies = prepared?.last === last ? prepared.copies : [];
    for (const { data, stamps, sum } of copies) rows.push({ data, stamps, digest: sum });
    for (const { data, stamps, digest: sum } of rows) {
      if (
        typeof data !== "string" ||
        typeof stamps !== "string" ||
        typeof sum !== "string" ||
        digest(data, stamps) !== sum
      )
        return;
      const items: (Item | null)[] = JSON.parse(data);
      const files = stamps.split("\n");
      if (files.length !== items.length + 1) return;
      for (const [i, item] of items.entries()) {
        const stamp = files[i]! + "\n";
        kept.set(stamp.slice(0, stamp.indexOf(":")), { stamp, item });
      }
    }
    return { kept, last, copies: [...copies] };
  }

  /** Verify every file before handing the inputs to the CLI. */
  async preparePast(record: MemoryRecord): Promise<PreparedPast | undefined> {
    return this.#prepare(record);
  }

  async #prepare(record: MemoryRecord, prepared?: PreparedPast): Promise<PreparedPast | undefined> {
    const batches = this.#batches(prepared);
    if (!batches) return;
    const { kept, last, copies } = batches;
    const paths: string[] = [];
    const positions: number[] = [];
    const items: (Item | null)[] = [];
    const directories = this.#directories();
    const folder = new LocalFolder(dirname(this.#file));
    for (const path of this.#paths()) {
      const known = kept.get(path);
      if (!known) {
        paths.push(path);
        positions.push(items.length);
        items.push(null);
      } else {
        kept.delete(path);
        if (folder.stamp(path) !== known.stamp) return;
        items.push(known.item);
      }
    }
    if (kept.size) return;
    const added = paths.length ? await record.additions(paths) : [];
    if (!added) return;
    for (const [i, item] of added.entries()) {
      const stamp = record.stampOf(item);
      if (!stamp || folder.stamp(paths[i]!) !== stamp) return;
      items[positions[i]!] = item;
    }
    const copy = snapshot(record, added);
    if (copy) copies.push(copy);
    return {
      input: pastInput(items.filter((item) => item !== null)),
      directories,
      copies,
      last,
    };
  }

  /** Search never needs write access, even for a missing or obsolete copy. */
  async past(record: MemoryRecord, prepared?: PreparedPast): Promise<ReturnType<typeof pastInput>> {
    try {
      // The service may have added more while the CLI loaded. Keep the
      // worker's unsaved batch if it still extends the same copy.
      const current = prepared && this.#directories() === prepared.directories;
      const candidate = current ? prepared : await this.#prepare(record, prepared);
      if (candidate && (current || this.#directories() === candidate.directories)) {
        const { copies, last, input } = candidate;
        try {
          if (copies.length)
            this.#use((db) => {
              db.exec("BEGIN IMMEDIATE");
              // Erase and redo discard every batch before changing a file.
              if (
                db.prepare("SELECT digest FROM past ORDER BY rowid DESC LIMIT 1").get()?.digest !==
                last
              )
                return;
              for (const copy of copies) this.#append(db, copy);
              db.exec("COMMIT");
            });
        } catch {
          // A read-only lookup can still use the additions.
        }
        return input;
      }
    } catch {
      // A damaged database cannot establish which messages are safe.
    }
    const items = await record.items({ requireComplete: true, readOnly: true, fresh: true });
    const input = pastInput(items);
    if (items.length) {
      try {
        const copy = snapshot(record, items);
        if (copy) {
          this.#use((db) => {
            db.exec("BEGIN IMMEDIATE");
            // An erase or redo may have finished during the strict read.
            if (!this.#matches(copy.stamps)) return;
            this.#save(db, copy);
            db.exec("COMMIT");
          });
        }
      } catch {
        // A read-only record needs no repair to answer this call.
      }
    }
    return input;
  }

  #open() {
    privateWrites();
    const db = new DatabaseSync(this.#file, { timeout: PATIENCE });
    try {
      // Without it, what is deleted here would stay in the file until something else took its place.
      db.exec("PRAGMA secure_delete = ON");
      if (current(db)) return db;
      db.exec("BEGIN IMMEDIATE");
      if (!current(db)) {
        for (const name of ["past", "made", "entry", "message", "pending"])
          db.exec(`DROP TABLE IF EXISTS ${name}`);
        db.exec(TABLES);
      }
      db.exec("COMMIT");
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  #use<T>(work: (db: DatabaseSync) => T): T {
    const db = this.#open();
    try {
      return work(db);
    } finally {
      db.close();
    }
  }

  /** The same for a writer. What is kept is of no use when it cannot be told what changed. */
  #tell(work: (db: DatabaseSync) => void) {
    try {
      this.#use(work);
    } catch {
      this.delete();
    }
  }

  delete() {
    for (const end of ["", "-journal"]) rmSync(`${this.#file}${end}`, { force: true });
  }

  /**
   * To be called before an item is written, and what it gives once that is done, with whether it was.
   * `again` is for an item that is there already and gets another text.
   */
  readonly #changing = (item: Item, record: MemoryRecord, again: boolean) => {
    const touches = again ? [item.id] : touchedBy(item);
    if (!touches) return () => {};
    return this.#pending(item.id, record, touches, again);
  };

  #pending(id: string, record: MemoryRecord, touches: string[], again: boolean) {
    let n: number | bigint | undefined;
    const add = () =>
      this.#tell((db) => {
        db.exec("BEGIN IMMEDIATE");
        if (again) db.exec("DELETE FROM past");
        const line = db.prepare("INSERT INTO pending (item, pid, touches) VALUES (?, ?, ?)");
        n = line.run(id, process.pid, JSON.stringify(touches)).lastInsertRowid;
        db.exec("COMMIT");
      });
    add();
    return (isWritten: boolean) => {
      if (!isWritten && n !== undefined) {
        const line = n;
        this.#tell((db) => db.prepare("DELETE FROM pending WHERE n = ?").run(line));
      }
      if (!isWritten) return;
      // It may have been made in the meantime with the old text.
      if (again) add();
      this.#ask(record);
    };
  }

  /** Makes it again soon. It takes at most half of the time, however fast items come. */
  #ask(record: MemoryRecord) {
    this.#isAsked = true;
    const go = async () => {
      await undefined;
      while (this.#isAsked) {
        this.#isAsked = false;
        const start = performance.now();
        await this.make(record).catch((error) =>
          console.error(`What holds could not be made ready for the hook: ${kindOf(error)}`),
        );
        if (this.#isAsked) await pause(performance.now() - start);
      }
      this.#going = undefined;
    };
    this.#going ??= go();
  }

  /** Resolves when nothing is being made. */
  over = async () => this.#going;

  readonly changing = Object.assign(this.#changing, {
    over: this.over,
    removing: (id: string, record: MemoryRecord) => this.#pending(id, record, [id], true),
  });

  /** Makes it from the record as it is now. */
  async make(record: MemoryRecord, now = () => new Date().toISOString()): Promise<void> {
    const versionIn = (db: DatabaseSync) => db.prepare("SELECT version FROM made").get()?.version;
    for (;;) {
      const [version, pending] = this.#use((db) => [
        versionIn(db),
        db.prepare("SELECT * FROM pending").all() as unknown as Pending[],
      ]);
      // One whose process is gone is in the record by now or never will be.
      const left = pending.filter(({ pid }) => !isAlive(pid));
      const erased = new Set(await record.erased());
      const items = await record.items();
      const made = madeOf(items, now());
      const copy = snapshot(record, items);
      const there = new Set(items.map(({ id }) => id));
      const isDone = ({ item }: Pending) => there.has(item) || erased.has(item);
      const done = [...left, ...pending.filter(isDone)];
      const isSaved = this.#use((db) => {
        db.exec("BEGIN IMMEDIATE");
        // Another one was faster, and may have read the record later than this one did.
        if (versionIn(db) !== version) return false;
        const add = db.prepare("INSERT INTO entry VALUES (?, ?, ?, ?)");
        db.exec("DELETE FROM entry; DELETE FROM made");
        for (const { place, from, to, kept } of made.entries) add.run(place, from, to, kept);
        // A later reading can find a shared decision beside a permission.
        db.exec("DELETE FROM message WHERE id GLOB 'news:*'");
        const put = db.prepare(
          "INSERT INTO message VALUES (?, ?) ON CONFLICT DO UPDATE SET matters = excluded.matters WHERE matters <> excluded.matters",
        );
        for (const [id, matters] of made.messages) put.run(id, Number(matters));
        const drop = db.prepare("DELETE FROM pending WHERE n = ?");
        for (const { n } of done) drop.run(n);
        this.#save(db, db.prepare("SELECT 1 FROM pending").get() ? undefined : copy);
        db.prepare("INSERT INTO made VALUES (?, ?)").run(crypto.randomUUID(), made.renamed);
        db.exec("COMMIT");
        return true;
      });
      if (isSaved) return;
    }
  }

  /** All of one moment, or undefined when it has to be made first. The file is held no longer than that. */
  #read<T>(work: (db: DatabaseSync, renamed: string, pending: Pending[]) => T): T | undefined {
    if (!existsSync(this.#file)) return undefined;
    try {
      return this.#use((db) => {
        db.exec("BEGIN");
        const made = db.prepare("SELECT renamed FROM made").get();
        if (!made) return undefined;
        const pending = db.prepare("SELECT * FROM pending").all() as unknown as Pending[];
        return work(db, String(made.renamed), pending);
      });
    } catch (error) {
      const code = (error as { errcode?: number }).errcode;
      if (code !== 11 && code !== 26) throw error;
      this.delete(); // it is damaged, or something else
      return undefined;
    }
  }

  /** `left`: a process stopped before it had made it again. */
  state(): "missing" | "ready" | "left" {
    const isLeft = this.#read((_, _renamed, pending) => pending.some(({ pid }) => !isAlive(pid)));
    return isLeft === undefined ? "missing" : isLeft ? "left" : "ready";
  }

  /**
   * What holds for each of the projects, under the name it has now, with what holds everywhere and
   * what is about nobody knows what. Undefined when it has to be made first.
   */
  held(projects: string[], now = new Date().toISOString()): Map<string, Kept[]> | undefined {
    return this.#read((db, renamed, pending) => {
      const names = new Map<string, string>(JSON.parse(renamed));
      const touched = new Set(pending.flatMap(({ touches }): string[] => JSON.parse(touches)));
      const entries = db.prepare(
        "SELECT kept FROM entry WHERE place = ? AND since <= ? AND (until IS NULL OR until > ?) ORDER BY rowid",
      );
      const heldFor = (project: string) =>
        [`for ${project}`, "everywhere", "unknown"]
          .flatMap((place) => entries.all(place, now, now))
          .map(({ kept }): Kept => JSON.parse(String(kept)))
          .filter(({ covers }) => !covers.some((id) => touched.has(id)));
      return new Map(
        projects.map((name) => names.get(name) ?? name).map((name) => [name, heldFor(name)]),
      );
    });
  }

  permissionOnly(message: string): boolean {
    return !this.matters(newsKey(message));
  }

  /** Leave out grants and messages that settled nothing that counts now. */
  matters(message: string): boolean {
    const one = "SELECT matters FROM message WHERE id = ?";
    return this.#read((db) => db.prepare(one).get(message)?.matters) !== 0;
  }
}

function madeOf(items: readonly Item[], now: string) {
  const { listed, changed } = listedOnward(items, now);
  const short = shortIds(decisionIds(items));
  const mattering = new Set(changed);
  const { items: current, nowOf } = readingsOf(items);
  const prior = Map.groupBy(
    items.filter((item) => item.kind === "decision" && nowOf(item.id) !== item.id),
    (item) => nowOf(item.id),
  );
  const byId = new Map(current.map((item) => [item.id, item]));
  const siblings = Map.groupBy(
    current.filter((one) => one.kind === "decision"),
    (one) => one.message,
  );
  const read = new Set<string>();
  const unclear = new Set<string>();
  for (const item of current) {
    if (item.kind !== "reading") continue;
    if (!item.first) read.add(item.message);
    if (
      item.decisions.some(
        (d) => d.missing || d.does.some((link) => agreed(link.checked) === "unclear"),
      )
    )
      unclear.add(item.message);
  }
  const entries = listed.flatMap(
    ({ entry, message, covers, repeats, affected, from, to = null }) => {
      mattering.add(message);
      const {
        by: _,
        now: _now,
        shown: _shown,
        accepted: _accepted,
        correction: _c,
        ...rest
      } = entry;
      const bare: DecisionEntry = {
        ...rest,
        words: entry.permission ? entry.words : "",
        before: [],
        does: [],
      };
      const decision = byId.get(entry.id);
      const source = byId.get(message);
      const fromMessage = source?.kind === "message" ? source : undefined;
      const changes =
        decision?.kind === "decision"
          ? decision.does.flatMap(({ to, how, checked }) => {
              if (how === "again" || agreed(checked) === "no") return [];
              const previous = byId.get(to);
              return previous?.kind === "decision" ? [to, previous.message] : [to];
            })
          : [];
      function protection() {
        if (decision?.kind === "decision" && decision.holdsBack) return "holdsBack";
        if (entry.due) return "due";
        if (entry.lasts === "until") return "until";
        if (entry.verbatim || entry.correction || (decision?.kind === "decision" && decision.after))
          return "owner";
        return undefined;
      }
      const kept: Kept = {
        entry: bare,
        short: short(entry.id),
        covers: [...covers, message],
        comparison: {
          message,
          ...(prior.has(entry.id) && { prior: prior.get(entry.id)!.map((item) => item.id) }),
          ...(decision?.kind === "decision" &&
            decision.lowStakes &&
            !repeats.length &&
            siblings.get(message)?.length === 1 && { lowStakes: true }),
          origins: [message, ...repeats].flatMap((id) => {
            const origin = byId.get(id);
            return origin?.kind === "message"
              ? [{ session: origin.session, saidAt: origin.saidAt }]
              : [];
          }),
          protected: protection(),
          changes: [...new Set([...changes, ...affected])],
          reading:
            !fromMessage || !read.has(message)
              ? "unread"
              : entry.missing || unclear.has(message)
                ? "unclear"
                : undefined,
        },
      };
      const text = JSON.stringify(kept);
      return placesOf(entry).map((place) => ({ place, from, to, kept: text }));
    },
  );
  // One that seems to settle nothing can still turn out to, when its session has replied.
  const messages = new Map<string, boolean>();
  for (const item of current) {
    if (item.kind !== "reading") continue;
    if (item.decisions.length && item.decisions.every((d) => d.permission)) {
      messages.set(item.message, false);
      messages.set(newsKey(item.message), false);
    } else if (!item.first || mattering.has(item.message)) {
      messages.set(item.message, mattering.has(item.message));
    }
  }
  const renamed = items.flatMap((item) =>
    item.kind === "message" ? (item.renamed ?? []).map(({ was, now }) => [was, now]) : [],
  );
  return {
    entries,
    messages,
    renamed: JSON.stringify([...new Map(renamed as [string, string][])]),
  };
}

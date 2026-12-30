/** Local only. Neither the key nor the hook's counters go into the record or its sync. */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Kept } from "./ready.ts";
import type { Draw, Usage } from "./usage.ts";

function local<T>(settings: string, work: (db: DatabaseSync) => T): T {
  const folder = join(settings, "comparison");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "local.db"), { timeout: 1000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}

export function batches(settings: string, session: string, ms?: number) {
  return local(settings, (db) => {
    db.exec("CREATE TABLE IF NOT EXISTS batch(session TEXT PRIMARY KEY, ms INTEGER)");
    if (ms !== undefined) {
      db.prepare(
        "INSERT INTO batch VALUES (?,?) ON CONFLICT(session) DO UPDATE SET ms=ms+excluded.ms",
      ).run(session, ms);
      return 0;
    }
    return Number(
      db.prepare("DELETE FROM batch WHERE session=? RETURNING ms").get(session)?.ms ?? 0,
    );
  });
}

type Facts = Kept["comparison"];
export interface Context {
  facts: Map<string, Facts>;
  previous: Set<string>;
  copyOf: Record<string, string>;
}

function exclusion(
  id: string,
  session: string,
  context: Context,
  tools: Set<string>,
): Draw["reason"] {
  const fact = context.facts.get(id);
  if (!fact) return "unread";
  if (fact.protected) return fact.protected;
  if (fact.changes.some((target) => context.previous.has(target) || tools.has(target)))
    return "changes";
  if (
    fact.origins.some(
      ({ session: author, saidAt }) =>
        author === session || saidAt <= (context.copyOf[author] ?? ""),
    )
  )
    return "own";
  if (fact.reading) return fact.reading;
  if (tools.has(id) || tools.has(fact.message)) return "tool";
  return undefined;
}

export function startOf(settings: string, now = new Date().toISOString()) {
  try {
    const run = readFileSync(join(settings, "comparison", "on"), "utf8").trim();
    if (!Number.isFinite(Date.parse(run)) || new Date(run).toISOString() !== run)
      throw new Error("comparison/on needs a UTC timestamp including milliseconds");
    return run <= now ? run : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

// A start can outwait the session lock and deliver without updating the look.
// Save assignments with the draw and retire them only after successful delivery.
export function pendingFor(settings: string, session: string) {
  const file = join(settings, "comparison", "local.db");
  const pending: Record<string, string> = {};
  if (!existsSync(file)) return pending;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pending'").get())
      for (const row of db
        .prepare("SELECT decision,message FROM pending WHERE session=?")
        .all(session))
        pending[String(row.decision)] = String(row.message);
    return pending;
  } finally {
    db.close();
  }
}

export function delivered(settings: string, session: string, ids: string[]) {
  local(settings, (db) => {
    const remove = db.prepare("DELETE FROM pending WHERE session=? AND decision=?");
    for (const id of ids) remove.run(session, id);
  });
}

export async function drawsFor(
  settings: string,
  usage: Usage,
  session: string,
  decisions: string[],
  context: Context,
  pending: Record<string, string>,
  now = new Date().toISOString(),
) {
  const tools = new Set<string>();
  const run = startOf(settings, now);
  const { events } = await usage.events(
    run || Object.keys(pending).length
      ? undefined
      : (path) => /\/(?:server|hook)(?:-\d+)?\.ndjson$/.test(path),
  );
  for (const event of events) {
    if (event.kind === "told" && event.session === session)
      for (const id of [...event.messages, ...(event.decisions ?? [])]) context.previous.add(id);
    if (event.kind === "served" && event.session === session)
      for (const id of [...event.decisions, ...event.others]) tools.add(id);
    if (event.kind === "searched" && event.session === session)
      for (const id of event.hits) tools.add(id);
  }
  const study = run ? (await import("./benefit.ts")).evidence(events) : undefined;
  const stopped = !!run && !!study?.stop(run);
  const active = stopped ? undefined : run;
  const release: string[] = [];
  const weekly = study?.rows.filter(
    (r) => r.low && Date.parse(r.at) > Date.parse(now) - 28 * 86400000,
  ).length;
  const proposed = weekly
    ? (await import("./benefit.ts")).chanceFor(
        weekly / 4,
        existsSync(join(settings, "comparison", "keep")) ? 1 : 5,
      )
    : 0.5;
  const draws = local(settings, (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS pending(session TEXT, decision TEXT, message TEXT, PRIMARY KEY(session,decision));
      CREATE TABLE IF NOT EXISTS secret(id INTEGER PRIMARY KEY, key BLOB);
      CREATE TABLE IF NOT EXISTS drawn(session TEXT, decision TEXT, PRIMARY KEY(session,decision));
    `);
    db.prepare("INSERT OR IGNORE INTO secret VALUES (1,?)").run(randomBytes(32));
    const key = db.prepare("SELECT key FROM secret WHERE id=1").get()?.key;
    if (!(key instanceof Uint8Array)) throw new Error("Missing comparison key");
    for (const { decision } of db
      .prepare("SELECT decision FROM drawn WHERE session=?")
      .all(session))
      context.previous.add(String(decision));
    let probability = 0.5;
    if (active) {
      db.exec("CREATE TABLE IF NOT EXISTS odds(month TEXT PRIMARY KEY, chance REAL)");
      const month = now.slice(0, 7);
      db.prepare("INSERT OR IGNORE INTO odds VALUES (?,?)").run(month, proposed);
      probability = Number(db.prepare("SELECT chance FROM odds WHERE month=?").get(month)?.chance);
    }
    const save = db.prepare("INSERT OR IGNORE INTO pending VALUES (?,?,?)");
    const claim = db.prepare("INSERT OR IGNORE INTO drawn VALUES (?,?)");
    // Another start may have claimed a pair since the look was read.
    for (const row of db
      .prepare("SELECT decision,message FROM pending WHERE session=?")
      .all(session))
      pending[String(row.decision)] = String(row.message);
    for (const [id, fact] of context.facts) {
      for (const old of fact?.prior ?? []) {
        if (!Object.hasOwn(pending, old)) continue;
        pending[id] = pending[old]!;
        delete pending[old];
        db.prepare("DELETE FROM pending WHERE session=? AND decision=?").run(session, old);
        save.run(session, id, pending[id]!);
        claim.run(session, id);
      }
    }
    for (const id of Object.keys(pending)) {
      const fact = context.facts.get(id);
      const ids = [id, ...(fact?.prior ?? [])];
      if (
        fact &&
        (!active ||
          !fact.lowStakes ||
          exclusion(id, session, context, tools) ||
          ids.some((old) => study?.closed.has(session + " " + old) || tools.has(old)) ||
          events.some((e) => e.kind === "correction" && ids.includes(e.decision)))
      )
        release.push(id);
    }
    return decisions.flatMap((decision): Draw[] => {
      if (!claim.run(session, decision).changes) return [];
      if (Object.hasOwn(pending, decision)) return [];
      const reason = exclusion(decision, session, context, tools);
      const fact = context.facts.get(decision);
      const low =
        fact?.lowStakes && !context.previous.has(fact.message) && !context.previous.has(decision);
      const eligible = !stopped && !reason && (!active || !!low);
      const chance = eligible ? probability : 0;
      const holdBack =
        eligible &&
        createHmac("sha256", key)
          .update(JSON.stringify([session, decision]))
          .digest()
          .readUInt32BE() /
          2 ** 32 <
          chance;
      if (active && holdBack) save.run(session, decision, fact!.message);
      return [
        {
          decision,
          eligible,
          ...(reason && { reason }),
          chance,
          holdBack,
          cost: low ? "low" : active ? "protected" : "unjudged",
          ...(run && { run }),
        },
      ];
    });
  });
  for (const draw of draws)
    if (draw.run && draw.holdBack)
      pending[draw.decision] = context.facts.get(draw.decision)!.message;
  return { draws, release, comparisonOff: !run && release.length > 0 };
}

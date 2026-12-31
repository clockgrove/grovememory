/**
 * Which sessions the hook tells. With GROVEMEMORY_CONFIG_DIR set, `node src/connect.ts on|off
 * [<session>...]` connects or disconnects them, or without an id the session it is run in, and
 * `node src/connect.ts` lists those that are connected.
 *
 * `sessions/<session>` in the settings' folder says `on` or `off`. A session without that file counts
 * as the one that it is a copy of. `origins/<session>` keeps the parent id only for copies.
 *
 * The hook asks this for every session there is, so nothing big is loaded here before it is needed.
 */
import { isSearchOnly } from "./search-only.ts";
import { shellAgent, shellSession as here } from "./agents.ts";
import { isSessionId } from "./ids.ts";
import { writeFailure } from "./sandbox.ts";
import { writeWhole } from "./whole-file.ts";
import { access, mkdir, readdir, readFile, rm, utimes } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { HookInput } from "./hook.ts";

/** Whether the owner turned the memory off: a file `off` is in the settings' folder. */
export const isOff = (settings: string) =>
  access(join(settings, "off")).then(
    () => true,
    () => false,
  );

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const textOf = (path: string) =>
  readFile(path, "utf8").catch((error) => {
    if (missing(error)) return undefined;
    throw error;
  });

async function put(folder: string, session: string, text: string) {
  if (!isSessionId(session)) throw new Error("That is no id of a session.");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeWhole(join(folder, session), text);
}

export async function connect(settings: string, session: string, isOn: boolean) {
  await put(join(settings, "sessions"), session, isOn ? "on" : "off");
  await utimes(join(settings, "sessions"), new Date(), new Date());
}

// Transitions alternate off and on. Keep closed periods too, since a restart scans old logs.
interface History {
  applied: string;
  changes: number[];
}
export async function switches(settings: string) {
  const saved = settings && (await textOf(join(settings, "switches")));
  let history = new Map<string, History>(saved ? JSON.parse(saved) : []);
  return {
    ids: () => history.keys(),
    applied: (id: string) => history.get(id)?.applied ?? "",
    allows(id: string, at = Infinity, through = at) {
      const changes = history.get(id)?.changes;
      if (!changes) return true;
      const next = changes.findIndex((time) => time > at);
      return next < 0 ? changes.length % 2 === 0 : next % 2 === 0 && changes[next]! > through;
    },
    async apply(rows: { id: string; revision: string; on: boolean }[], now: number) {
      const next = new Map(history);
      let changed = false;
      for (const { id, revision, on } of rows) {
        const { changes: previous, applied } = history.get(id) ?? { changes: [], applied: "" };
        if (applied === revision && on === (previous.length % 2 === 0)) continue;
        const changes = [...previous];
        if (on !== (changes.length % 2 === 0)) changes.push(Math.max(now, changes.at(-1) ?? 0));
        next.set(id, { changes, applied: revision });
        changed = true;
      }
      if (changed) {
        await put(settings, "switches", JSON.stringify([...next]));
        history = next;
      }
      return changed;
    },
  };
}

async function names(settings: string, folder: string) {
  return readdir(join(settings, folder)).catch((error) => {
    if (missing(error)) return [];
    throw error;
  });
}

/** Only a full scan can tell a missing log from one that simply hasn't grown. */
export async function pruneOrigins(settings: string, logs: string[]) {
  const origins = await names(settings, "origins");
  if (!origins.length) return;
  const { sessionOfLog } = await import("./logs.ts");
  const live = new Set<string>();
  for (const path of logs) {
    const id = await sessionOfLog(path);
    if (id) live.add(id);
  }
  const folder = join(settings, "origins");
  const parents = new Map<string, string>();
  for (const session of origins.filter(isSessionId)) {
    const parent = await textOf(join(folder, session));
    if (parent !== undefined) parents.set(session, parent);
  }

  // A missing copy can still carry a live descendant's connection to its original.
  const explicit = new Set(await names(settings, "sessions"));
  for (const [session, parent] of parents) {
    if (!live.has(session)) continue;
    let ancestor = parent;
    const seen = new Set<string>();
    while (!live.has(ancestor) && !explicit.has(ancestor) && !seen.has(ancestor)) {
      seen.add(ancestor);
      const next = parents.get(ancestor);
      if (!next || !isSessionId(next)) break;
      ancestor = next;
    }
    if (ancestor !== parent) await put(folder, session, ancestor);
  }
  for (const [session, parent] of parents) {
    if (!live.has(session) || !parent) await rm(join(folder, session), { force: true });
  }
}

/** The original session, when this one is a copy. */
async function originOf(
  settings: string,
  session: string,
  log?: () => Promise<string | undefined>,
) {
  const folder = join(settings, "origins");
  const kept = await textOf(join(folder, session));
  if (kept || !log) return kept;
  const path = await log();
  if (!path) return;
  const { copyIn } = await import("./logs.ts");
  const copy = await copyIn(path).catch((error) => {
    if (missing(error)) return undefined; // Claude Code has not written it yet
    throw error;
  });
  const origin = copy?.session === session && copy.of;
  if (!origin || !isSessionId(origin)) return undefined;
  await put(folder, session, origin);
  await utimes(folder, new Date(), new Date());
  return origin;
}

/**
 * Whether the hook tells this session. Explicit switches take precedence over inherited ones.
 */
export async function isConnected(
  settings: string,
  {
    session_id,
    transcript_path,
    copilot,
  }: Pick<HookInput, "session_id" | "transcript_path" | "copilot">,
  folders?: string[],
): Promise<boolean> {
  const log = async (session: string) => {
    if (copilot) {
      const { liveLogs } = await import("./logs.ts");
      const roots = liveLogs(folders ?? []).roots;
      for (const root of roots) {
        if (basename(root) !== "session-state") continue;
        const file = join(root, session, "events.jsonl");
        if (
          await access(file).then(
            () => true,
            () => false,
          )
        )
          return file;
      }
    }
    if (!transcript_path || session === session_id) return transcript_path;
    const { parentLog } = await import("./logs.ts");
    return parentLog(transcript_path, session);
  };
  const seen = new Set<string>();
  for (let session = session_id; session && !seen.has(session); ) {
    seen.add(session);
    if (!isSessionId(session)) return false;
    const own = await textOf(join(settings, "sessions", session));
    if (own !== undefined) return own === "on";
    const current = session;
    session = (await originOf(settings, session, () => log(current))) ?? "";
  }
  return false;
}

/** The connected sessions, with the one that each is a copy of. */
export async function connected(settings: string) {
  const all = new Set([
    ...(await names(settings, "sessions")),
    ...(await names(settings, "origins")),
  ]);
  const found: { session: string; copyOf?: string }[] = [];
  for (const session of [...all].filter((name) => !name.startsWith(".")).sort()) {
    if (!(await isConnected(settings, { session_id: session }))) continue;
    const copyOf = await originOf(settings, session);
    found.push({ session, ...(copyOf && { copyOf }) });
  }
  return found;
}

export async function runConnect(args: string[]) {
  const { GROVEMEMORY_CONFIG_DIR: settings } = process.env;
  try {
    if (!settings) throw new Error("GROVEMEMORY_CONFIG_DIR is not set.");
    const [what, ...given] = parseArgs({ args, allowPositionals: true }).positionals;
    if (what !== undefined && what !== "on" && what !== "off")
      throw new Error("Use it with `on` or `off` and the ids of sessions, or with nothing.");
    const sessions = given.length ? given : here ? [here] : [];
    if (what && !sessions.length) throw new Error("Give the id of a session: /status shows it.");
    if (what) for (const session of sessions) await connect(settings, session, what === "on");
    const all = await connected(settings);
    console.log(all.length ? "Connected:" : "No session is connected.");
    for (const { session, copyOf } of all)
      console.log(`${session}${copyOf ? `, a copy of ${copyOf}` : ""}`);
    if (what === "on" && here && sessions.includes(here)) {
      if (!(await isOff(settings)) && (await switches(settings)).allows(here))
        console.log(
          (await import("./session-help.ts")).sessionHelp(settings, await isSearchOnly(settings)),
        );
      if (shellAgent?.binary !== "claude")
        console.log(
          "If this session was open before grovememory setup ran, tell the person to quit and resume it. Until then it hears nothing.",
        );
    }
  } catch (error) {
    console.error((settings && writeFailure(error, settings)) || (error as Error).message);
    process.exitCode = 1;
  }
}

if (import.meta.main) await runConnect(process.argv.slice(2));

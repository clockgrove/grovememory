import { t3 } from "./t3.ts";
/**
 * Which sessions the hook tells. With GROVEMEMORY_CONFIG_DIR set, `node src/connect.ts on|off
 * [<session>...]` connects or disconnects them, or without an id the session it is run in, and
 * `node src/connect.ts` lists manual switches.
 *
 * `sessions/<session>` in the settings' folder says `on` or `off`. A session without that file counts
 * as the one that it is a copy of. `origins/<session>` keeps the parent id only for copies.
 *
 * The hook asks this for every session there is, so nothing big is loaded here before it is needed.
 */

import { feederSettings, searchOnlyMode, isSearchOnly } from "./search-only.ts";
import {
  antigravity,
  antigravityHelp,
  antigravityEvidence,
  antigravityTranscript,
} from "./antigravity.ts";
import { shellAgent, shellSession as here } from "./agents.ts";
import { isSessionId } from "./ids.ts";
import { writeFailure } from "./sandbox.ts";
import { writeWhole } from "./whole-file.ts";
import { access, mkdir, readdir, readFile, rm, utimes } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { RunEvidence } from "./logs.ts";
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
export async function pruneOrigins(
  settings: string,
  logs: string[],
  conversations?: ReadonlySet<string>,
) {
  const origins = await names(settings, "origins");
  const automatic = await names(settings, "automatic");
  if (!origins.length && !automatic.length) return;
  const { sessionOfLog } = await import("./logs.ts");
  const live = new Set(conversations);
  for (const path of logs) {
    const id = await sessionOfLog(path);
    if (id) live.add(id);
  }
  for (const id of automatic.filter(isSessionId))
    if (!live.has(id)) await rm(join(settings, "automatic", id), { force: true });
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

/** Parent id for a copy, undefined for no known parent, null when the log is not ready. */
async function originOf(
  settings: string,
  session: string,
  log?: () => Promise<string | undefined>,
) {
  const folder = join(settings, "origins");
  const kept = await textOf(join(folder, session));
  if (kept || !log) return kept;
  const path = await log();
  if (!path) return null;
  const { copiedInto } = await import("./logs.ts");
  const result = await copiedInto(path).catch((error) => {
    if (missing(error)) return undefined; // Claude Code has not written it yet
    throw error;
  });
  if (!result?.own && !result?.copy) return null;
  const copy = result.copy;
  const origin = copy?.session === session && copy.of;
  if (!origin || !isSessionId(origin)) return undefined;
  await put(folder, session, origin);
  await utimes(folder, new Date(), new Date());
  return origin;
}

export async function connectionMode(settings: string) {
  const config = await feederSettings(settings);
  if (searchOnlyMode(config)) return "search";
  return config &&
    typeof config === "object" &&
    "autoConnect" in config &&
    config.autoConnect === true
    ? "interactive"
    : "manual";
}

/**
 * Whether the hook tells this session. Explicit switches take precedence over inherited ones.
 */
export async function isConnected(...args: Parameters<typeof connection>): Promise<boolean> {
  return !!(await connection(...args));
}

export async function connection(
  settings: string,
  {
    session_id,
    transcript_path,
    copilot,
    antigravity: agy,
  }: Pick<HookInput, "session_id" | "transcript_path" | "copilot" | "antigravity">,
  folders?: string[],
  mode?: Awaited<ReturnType<typeof connectionMode>>,
): Promise<false | "manual" | "automatic" | "pending-origin"> {
  const log = async (session: string) => {
    if (agy) return antigravityTranscript(session);
    if (shellAgent?.transcript && !transcript_path && !copilot)
      return shellAgent.transcript(session);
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
  if (!isSessionId(session_id)) return false;
  const [own, policy] = await Promise.all([
    textOf(join(settings, "sessions", session_id)),
    mode ?? connectionMode(settings),
  ]);
  if (own !== undefined) return own === "on" && "manual";
  const folder = join(settings, "automatic");
  // Classification follows origin discovery. Later hooks need only the saved links.
  const known = policy === "interactive" ? await textOf(join(folder, session_id)) : undefined;
  const evidence: RunEvidence | undefined = known?.startsWith("{") ? JSON.parse(known) : undefined;
  const seen = new Set<string>();
  let path: string | undefined;
  const locate = async (id: string) => {
    if (id !== session_id) return log(id);
    return (path ??= await log(id));
  };
  for (let session = session_id; session && !seen.has(session); ) {
    seen.add(session);
    if (!isSessionId(session)) return false;
    if (session !== session_id) {
      const inherited = await textOf(join(settings, "sessions", session));
      if (inherited !== undefined) return inherited === "on" && "manual";
    }
    const current = session;
    const parent = await originOf(
      settings,
      session,
      !agy && evidence?.interactive !== undefined && current === session_id
        ? undefined
        : () => locate(current),
    );
    if (parent === null && policy === "search") return "pending-origin";
    session = parent ?? "";
  }
  if (policy !== "interactive") return policy === "search" && "automatic";
  const saved = evidence?.interactive === true && "automatic";
  if (evidence?.offset === undefined && evidence?.interactive !== undefined) return saved;
  if (!agy && !copilot && !transcript_path) return saved;
  const file = await locate(session_id);
  if (!file) return false;
  const { interactiveRun, t3Evidence } = await import("./logs.ts");
  const sessions = agy ? t3().sessions : undefined;
  const result = await (sessions?.has(session_id)
    ? t3Evidence(file, session_id, sessions)
    : agy
      ? antigravityEvidence(session_id)
      : interactiveRun(file, session_id, evidence)
  ).catch((error) => {
    if (!missing(error)) throw error;
  });
  if (!result) return false;
  const next = JSON.stringify(result);
  if (next !== known) {
    await put(folder, session_id, next);
    if (result.interactive !== evidence?.interactive) await utimes(folder, new Date(), new Date());
  }
  return result.interactive === true && "automatic";
}

/** The connected sessions, with the one that each is a copy of. */
export async function connected(settings: string) {
  const [policy, manual, origins] = await Promise.all([
    connectionMode(settings),
    names(settings, "sessions"),
    names(settings, "origins"),
  ]);

  const automatic = policy === "interactive" ? await names(settings, "automatic") : [];
  const all = new Set([...automatic, ...manual, ...origins]);
  const found: { session: string; copyOf?: string }[] = [];
  for (const session of [...all].filter((name) => !name.startsWith(".")).sort()) {
    if (!(await isConnected(settings, { session_id: session }, undefined, policy))) continue;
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
    if (!what) {
      const mode = await connectionMode(settings);
      console.log(
        mode === "manual"
          ? "New sessions do not connect automatically."
          : mode === "search"
            ? "New sessions connect automatically for search."
            : "New interactive sessions connect automatically. Unattended runs need connect on.",
      );
      const ids = (await names(settings, "sessions")).filter(isSessionId).sort();
      console.log(ids.length ? "Switched by hand:" : "No sessions switched by hand.");
      for (const id of ids) console.log(id, await textOf(join(settings, "sessions", id)));
      return;
    }
    for (const session of sessions) await connect(settings, session, what === "on");
    const all = await connected(settings);
    console.log(all.length ? "Connected:" : "No connected sessions to list.");
    for (const { session, copyOf } of all)
      console.log(`${session}${copyOf ? `, a copy of ${copyOf}` : ""}`);
    if (what === "on" && here && sessions.includes(here)) {
      if (!(await isOff(settings)) && (await switches(settings)).allows(here))
        console.log(
          shellAgent === antigravity
            ? antigravityHelp(await isSearchOnly(settings))
            : (await import("./session-help.ts")).sessionHelp(
                settings,
                shellAgent?.searchOnly || (await isSearchOnly(settings)),
              ),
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

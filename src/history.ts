import { stat } from "node:fs/promises";
import { type Entry, type Run, wholeResult } from "./entries.ts";
import { pastInputs } from "./past-tools.ts";
import { toolInputs } from "./mcp.ts";
import { find, type LogOptions, type NewMessage } from "./logs.ts";
import { notMine } from "./not-mine.ts";

// biome-ignore lint/suspicious/noExplicitAny: private tool arguments vary by harness.
type Row = any;
interface Completion {
  at: string;
  failed: boolean;
  text: string;
}
const memoryTools = new Set([...Object.keys(toolInputs()), ...Object.keys(pastInputs)]);

export function memoryCall(name: string, input: Row, harness: string) {
  if (name.startsWith("mcp__grovememory__")) return true;
  if (
    harness === "antigravity" &&
    (name.startsWith("mcp_grovememory_") ||
      (name === "call_mcp_tool" && input?.ServerName === "grovememory"))
  )
    return true;
  if (harness === "claude-code" && name !== "Bash") return false;
  if (memoryTools.has(name) || /^grove[-_]?memory[._-]/i.test(name)) return true;
  if (
    ![
      "run_command",
      "Bash",
      "bash",
      "powershell",
      "shell",
      "exec_command",
      "shell_command",
      "exec",
    ].includes(name)
  )
    return false;
  const value = input?.CommandLine ?? input?.command ?? input?.cmd ?? input;
  const command = Array.isArray(value) ? value.join(" ") : value;
  if (typeof command !== "string") return false;
  // Both forms printed by sessionHelp, including quoted paths and settings prefixes.
  if (/(?:^|[\s/;&|('"`])grovememory(?:\.[jt]s)?['"]?\s+['"]?session\b/.test(command)) return true;
  for (const match of command.matchAll(/(?:^|[\s/'"])session\.[jt]s['"]?\s+['"]?(\w+)/g))
    if (memoryTools.has(match[1]!)) return true;
  return false;
}

export function scriptFailed(text: string) {
  return text.startsWith("Script failed");
}

export function finish(run: Run, result: Completion): Run {
  const done = {
    ...run,
    running: false as const,
    failed:
      result.failed ||
      (run.harness === "codex" && run.name === "exec" && scriptFailed(result.text)),
    durationMs: Date.parse(result.at) - Date.parse(run.at),
  };
  if (memoryCall(run.name, run.input, run.harness)) return done;
  const text = result.text;
  const kept = keptResult(text);
  return kept === text ? { ...done, result: text } : { ...done, result: kept, [wholeResult]: text };
}

export function keptResult(text: string) {
  if (text.length <= 1100) return text;
  const first = text.slice(0, 700).replace(/[\uD800-\uDBFF]$/, "");
  const last = text.slice(-400).replace(/^[\uDC00-\uDFFF]/, "");
  return `${first}\n[cut from ${text.length} characters]\n${last}`;
}

export type Options = Pick<LogOptions, "projects" | "notMine" | "withoutTerminal" | "nowCalled">;

export function typed(message: NewMessage, harness: string, legacyIds?: string[]): Entry {
  const { id, saidAt: at, session, project, text, answering, answeringAt, model } = message;
  return {
    id,
    at,
    session,
    project,
    harness,
    kind: "typed",
    text,
    answering,
    answeringAt,
    model,
    ...(legacyIds?.length && { legacyIds }),
  };
}

export interface Result extends Completion {
  session: string;
  project?: string | undefined;
  answered?: boolean;
}

export interface Sink {
  historyStore?: boolean;
  fallback?: HistoryProjects;
  signal?: AbortSignal;
  entry(entry: Entry, location?: Location): Promise<void> | void;
  result(id: string, result: Result, location?: Location): Promise<void> | void;
}

export async function visit(
  parts: Parameters<typeof find>[0],
  options: Options & Pick<LogOptions, "allows">,
  harness: string,
  sink: Sink,
) {
  const filters = { ...options, notMine: options.notMine ?? (await notMine()) };
  for await (const found of find(
    parts,
    filters,
    () => {},
    () => sink.signal?.throwIfAborted(),
  )) {
    const { message, legacyIds } = found;
    if (message.agent === harness) await sink.entry(typed(message, harness, legacyIds), found);
  }
}

type Place = () => Promise<string> | string;
interface Location {
  answeringStart?: number;
  answeringSession?: string;
  answeringProjects?: string[];
  cwd?: string;
  place?: Place;
}

async function gone(cwd: string) {
  try {
    await stat(cwd);
    return false;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

export class HistoryProjects {
  private readonly missing = new Map<string, boolean>();
  readonly repositories = new Map<string, { cwd: string; place: Place }>();
  readonly parents = new Map<string, string>();

  // A helper's log can sort before its parent's, or be all that remains.
  private repository(session: string, cwd: string) {
    const own = this.repositories.get(session);
    if (own) return own.cwd === cwd ? own.place : undefined;
    let id = this.parents.get(session);
    if (!id) return;
    const seen = new Set([session]);
    while (id && !seen.has(id)) {
      const header = this.repositories.get(id);
      if (header) return header.cwd === cwd ? header.place : undefined;
      seen.add(id);
      id = this.parents.get(id);
    }
  }

  async resolve(session: string, { cwd, place }: Location) {
    if (typeof cwd !== "string" || !cwd) return;
    const fallback = place ?? this.repository(session, cwd);
    if (!fallback) return;
    if (!this.missing.has(cwd)) this.missing.set(cwd, await gone(cwd));
    if (this.missing.get(cwd)) return fallback();
  }
}

export class History {
  readonly fallback = new HistoryProjects();
  readonly entries = new Map<string, Location & { entry: Entry }>();
  readonly results = new Map<string, Completion>();
  readonly titles = new Map<string, string>();
  readonly unattended = new Set<string>();

  result(id: string, result: Result) {
    this.results.set(id, result);
  }

  entry(entry: Entry, { cwd, place }: Location = {}) {
    if (!this.entries.has(entry.id)) this.entries.set(entry.id, { entry, cwd, place });
  }

  async read(parts: Parameters<typeof find>[0], options: Options, harness: string) {
    await visit(parts, options, harness, this);
    // A resumed rollout may still contain the legacy event replaced in another copy.
    for (const { entry } of this.entries.values()) {
      if (entry.kind === "typed" && entry.legacyIds)
        for (const id of entry.legacyIds) if (id !== entry.id) this.entries.delete(id);
    }
    const history: Entry[] = [];
    for (let { entry, cwd, place } of this.entries.values()) {
      const result = this.results.get(entry.id);
      if (entry.kind === "run" && result) entry = finish(entry, result);
      if (!entry.project && options.projects?.[entry.session] === undefined) {
        const project = await this.fallback.resolve(entry.session, { cwd, place });
        if (project) entry.project = project;
      }
      if (this.unattended.has(entry.session)) entry.unattended = true;
      const title = this.titles.get(entry.session);
      if (title) entry.title = title;
      history.push(entry);
    }
    return history.sort((a, b) => a.at.localeCompare(b.at));
  }
}

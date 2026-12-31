import { type Entry, type Run, wholeResult } from "./entries.ts";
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
const memoryTools = new Set(Object.keys(toolInputs()));

function memoryCall(name: string, input: Row, harness: string) {
  if (name.startsWith("mcp__grovememory__")) return true;
  if (harness === "claude-code" && name !== "Bash") return false;
  if (memoryTools.has(name) || /^grove[-_]?memory[._-]/i.test(name)) return true;
  if (
    !["Bash", "bash", "powershell", "shell", "exec_command", "shell_command", "exec"].includes(name)
  )
    return false;
  const value = input?.command ?? input?.cmd ?? input;
  const command = Array.isArray(value) ? value.join(" ") : value;
  if (typeof command !== "string") return false;
  // Both forms printed by sessionHelp, including quoted paths and settings prefixes.
  if (/(?:^|[\s/;&|('"`])grovememory(?:\.[jt]s)?['"]?\s+['"]?session\b/.test(command)) return true;
  for (const match of command.matchAll(/(?:^|[\s/'"])session\.[jt]s['"]?\s+['"]?(\w+)/g))
    if (memoryTools.has(match[1]!)) return true;
  return false;
}

export function finish(run: Run, result: Completion): Run {
  const done = {
    ...run,
    running: false as const,
    failed:
      result.failed ||
      (run.harness === "codex" && run.name === "exec" && result.text.startsWith("Script failed")),
    durationMs: Date.parse(result.at) - Date.parse(run.at),
  };
  if (memoryCall(run.name, run.input, run.harness)) return done;
  const text = result.text;
  if (text.length <= 1100) return { ...done, result: text };
  const first = text.slice(0, 700).replace(/[\uD800-\uDBFF]$/, "");
  const last = text.slice(-400).replace(/^[\uDC00-\uDFFF]/, "");
  return {
    ...done,
    result: `${first}\n[cut from ${text.length} characters]\n${last}`,
    [wholeResult]: text,
  };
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

export class History {
  readonly entries = new Map<string, Entry>();
  readonly results = new Map<string, Completion>();
  readonly titles = new Map<string, string>();
  readonly repositories = new Map<string, () => Promise<string> | string>();
  readonly parents = new Map<string, string>();
  readonly unattended = new Set<string>();

  // A helper's log can sort before its parent's, or be all that remains.
  private repository(session: string) {
    const own = this.repositories.get(session);
    if (own) return own();
    let id = this.parents.get(session);
    if (!id) return;
    const seen = new Set([session]);
    while (id && !seen.has(id)) {
      const place = this.repositories.get(id);
      if (place) return place();
      seen.add(id);
      id = this.parents.get(id);
    }
  }

  add(entry: Entry) {
    if (!this.entries.has(entry.id)) this.entries.set(entry.id, entry);
  }

  async read(parts: Parameters<typeof find>[0], options: Options, harness: string) {
    const filters = { ...options, notMine: options.notMine ?? (await notMine()) };
    for await (const { message, legacyIds } of find(parts, filters, () => {})) {
      if (message.agent === harness) this.add(typed(message, harness, legacyIds));
    }
    // A resumed rollout may still contain the legacy event replaced in another copy.
    for (const entry of this.entries.values()) {
      if (entry.kind === "typed" && entry.legacyIds)
        for (const id of entry.legacyIds) if (id !== entry.id) this.entries.delete(id);
    }
    const history: Entry[] = [];
    for (let entry of this.entries.values()) {
      const result = this.results.get(entry.id);
      if (entry.kind === "run" && result) entry = finish(entry, result);
      if (!entry.project && options.projects?.[entry.session] === undefined)
        entry.project = await this.repository(entry.session);
      if (this.unattended.has(entry.session)) entry.unattended = true;
      const title = this.titles.get(entry.session);
      if (title) entry.title = title;
      history.push(entry);
    }
    return history.sort((a, b) => a.at.localeCompare(b.at));
  }
}

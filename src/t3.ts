import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { projectName } from "./items.ts";

const id = z.string().min(1);
const provider = z.object({
  appThreadId: id,
  nativeThreadRef: z.object({ nativeId: id.nullable() }).nullish(),
});
const thread = z.object({ id, title: z.string(), projectId: id.optional() });
const project = z.object({ project_id: id, title: z.string() });
const message = z.object({
  threadId: id,
  role: z.literal("user"),
  text: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  createdBy: z.enum(["user", "agent", "system"]),
  creationSource: z.enum(["web", "mobile", "mcp", "provider", "server"]),
  scheduledTaskId: id.optional(),
});

export interface T3Thread {
  title: string;
  project?: string;
  through?: number;
  latestPrompt?: number;
  prompts: Map<string, { at: number; typed: boolean }[]>;
}

const digest = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

function read(db: DatabaseSync) {
  db.exec("BEGIN");
  function* rows(table: string) {
    const filter =
      table === "messages" ? " WHERE json_extract(payload_json,'$.role') IS NOT 'assistant'" : "";
    for (const row of db
      .prepare("SELECT payload_json FROM orchestration_v2_projection_" + table + filter)
      .iterate())
      yield JSON.parse(String(row.payload_json));
  }
  const projects = new Map<string, string>();
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='projection_projects'").get())
    for (const row of db.prepare("SELECT project_id, title FROM projection_projects").iterate()) {
      const { project_id, title } = project.parse(row);
      const name = projectName(title);
      if (name) projects.set(project_id, name);
    }
  const threads = new Map<string, T3Thread>();
  for (const row of rows("threads")) {
    const { id, title, projectId } = thread.parse(row);
    threads.set(id, { title, project: projects.get(projectId ?? ""), prompts: new Map() });
  }
  const sessions = new Map<string, T3Thread>();
  for (const row of rows("provider_threads")) {
    const { appThreadId, nativeThreadRef } = provider.parse(row);
    const target = threads.get(appThreadId);
    const native = nativeThreadRef?.nativeId;
    if (!target || !native) continue;
    if (sessions.has(native) && sessions.get(native) !== target)
      throw new Error("ambiguous session");
    sessions.set(native, target);
  }
  for (const row of rows("messages")) {
    if (row.role === "system") continue;
    const m = message.parse(row);
    const target = threads.get(m.threadId);
    if (!target) continue;
    const key = digest(m.text);
    const list = target.prompts.get(key) ?? [];
    const at = Date.parse(m.createdAt);
    target.latestPrompt = Math.max(target.latestPrompt ?? at, at);
    list.push({
      at,
      typed: m.createdBy === "user" && m.scheduledTaskId === undefined,
    });
    target.prompts.set(key, list);
  }
  for (const target of threads.values())
    for (const list of target.prompts.values()) list.sort((a, b) => a.at - b.at);
  return sessions;
}

const database = () =>
  join(process.env.T3CODE_HOME || join(homedir(), ".t3"), "userdata", "statev2.sqlite");

// A scan can outlive a write to an existing thread, including a WAL checkpoint.
export function t3Version() {
  const path = database();
  try {
    return [path, path + "-wal"]
      .map((file) => {
        const info = statSync(file, { bigint: true, throwIfNoEntry: false });
        return info && [info.ino, info.size, info.ctimeNs].join("/");
      })
      .join(":");
  } catch {
    return undefined;
  }
}

export function t3(): { sessions: Map<string, T3Thread>; problem?: string } {
  const path = database();
  try {
    if (!existsSync(path))
      return { sessions: new Map(), problem: "database missing or inaccessible" };
    using db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
    return { sessions: read(db) };
  } catch (error) {
    const problem =
      error instanceof Error && /locked|busy/i.test(error.message)
        ? "database locked"
        : error instanceof Error && /malformed|not a database/i.test(error.message)
          ? "database damaged"
          : "unreadable database or unknown projection format";
    return { sessions: new Map(), problem };
  }
}

// T3 Code 0.1.18 withMessageSenderNote. A leading command bypasses the wrapper.
const note =
  /^\[T3 Code: (?:the agent in T3 thread "(?:[^"\\]|\\.)*"(?: on linked environment "(?:[^"\\]|\\.)*")? sent this message, not the user\.|scheduled task "(?:[^"\\]|\\.)*" sent this prompt, not the user typing in this chat\.|this message came through T3 Code's tools, not from the user typing in this chat\.)\](?:\r?\n\r?\n|$)/;

// Each native log has its own cursor, even when it shares a thread.
export function t3Prompts() {
  const used = new Set<object>();
  return (thread: T3Thread | undefined, raw: string, timestamp: string | number) => {
    const text = raw.replace(note, "");
    if (text !== raw) return { text, typed: false };
    // A thread may switch providers. Never consume a prompt just because it
    // comes next in that thread. Its projection precedes its native log row.
    const time = new Date(timestamp).getTime();
    const wholeSecond =
      typeof timestamp === "string" &&
      /:\d\d(?:Z|[+-]\d\d:?\d\d)?$/.test(timestamp) &&
      !timestamp.includes(".");
    const through = time + (wholeSecond ? 999 : 0);
    // History workers receive their own copy and checkpoint the range they consulted.
    if (thread && Number.isFinite(through)) thread.through = Math.max(thread.through ?? 0, through);
    const matches = thread?.prompts.get(digest(text));
    const index = matches?.findLastIndex((m) => m.at <= through) ?? -1;
    const match = matches?.[index];
    // Native interruptions have no projection. Once the thread advances
    // past this row, stop retrying it without overriding native evidence.
    if (!match)
      return {
        text,
        typed: undefined,
        pending:
          Number.isFinite(through) &&
          (thread?.latestPrompt === undefined || thread.latestPrompt <= through),
      };
    const previous = matches?.[index - 1];
    if (
      used.has(match) ||
      previous?.at === match.at ||
      (wholeSecond && previous && previous.at >= time)
    )
      return { text, typed: false };
    used.add(match);
    return { text, typed: match.typed };
  };
}

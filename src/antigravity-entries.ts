import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { antigravity } from "./antigravity.ts";
import { hash } from "./history-info.ts";
import type { Sink } from "./history.ts";
import { isSessionId } from "./ids.ts";
import { projectName } from "./items.ts";
import { lines, repositoryAt } from "./logs.ts";

// biome-ignore lint/suspicious/noExplicitAny: private transcript rows and tool arguments.
type Row = any;
function parse(line: string): Row {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function conversation(path: string) {
  if (basename(path) !== "transcript_full.jsonl") return;
  const folder = dirname(dirname(dirname(path)));
  const session = basename(folder);
  if (
    isSessionId(session) &&
    basename(dirname(folder)) === "brain" &&
    path === join(folder, ".system_generated", "logs", "transcript_full.jsonl")
  )
    return { brain: dirname(folder), session };
}

function antigravityParent(brain: string, session: string) {
  if (!isSessionId(session)) return;
  const folder = join(dirname(brain), "conversations");
  try {
    using db = new DatabaseSync(join(folder, session + ".db"), { readOnly: true });
    const row = db.prepare("SELECT * FROM parent_references ORDER BY rowid DESC LIMIT 1").get();
    if (!row) return;
    const direct = row.parent_conversation_id ?? row.conversation_id;
    if (isSessionId(direct) && direct !== session) return direct;
    // The binary reference can contain both trajectory and conversation UUIDs.
    if (!(row.data instanceof Uint8Array)) return;
    const ids = new TextDecoder()
      .decode(row.data)
      .match(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi)
      ?.filter((id) => id !== session);
    return (
      ids?.find((id) => existsSync(join(brain, id)) || existsSync(join(folder, id + ".db"))) ??
      ids?.[0]
    );
  } catch {
    return;
  } // Optional, and the schema belongs to agy.
}

export async function antigravityCopy(path: string) {
  const found = conversation(path);
  if (found) {
    const { brain, session } = found;
    const of = antigravityParent(brain, session);
    const own = existsSync(path);
    if (!of) return { copy: undefined, own };
    // The fork starts with its first new step. SessionStart can precede it.
    let until = new Date().toISOString();
    if (own)
      for await (const { line } of lines(path, 0)) {
        try {
          until = new Date(JSON.parse(line).created_at).toISOString();
          break;
        } catch {
          continue;
        }
      }
    return { copy: { session, of, until }, own };
  }
}

async function* terminal(brain: string) {
  try {
    for await (const { line } of lines(join(dirname(brain), "history.jsonl"), 0)) {
      const row = parse(line);
      if (
        isSessionId(row?.conversationId) &&
        (row.type == null || row.type === "slash") &&
        typeof row.display === "string" &&
        row.display.trim()
      )
        yield {
          session: row.conversationId,
          display: row.display.trim(),
          slash: row.type === "slash",
          workspace: row.workspace,
        };
    }
  } catch {
    return;
  }
}
export async function antigravityInteractive(brain: string, session: string) {
  for await (const row of terminal(brain)) if (row.session === session) return true;
  return false;
}

export interface Details {
  prompts: string[];
  slash?: boolean;
  workspace?: string;
  title?: string;
  parent?: string;
}

async function details(brain: string) {
  const all = new Map<string, Details>();
  function get(id: string) {
    let item = all.get(id);
    if (!item) all.set(id, (item = { prompts: [] }));
    return item;
  }
  for await (const { session, display, workspace, slash } of terminal(brain)) {
    const item = get(session);
    if (slash) item.slash = true;
    else item.prompts.push(hash(display));
    if (typeof workspace === "string") item.workspace = workspace;
  }
  try {
    using db = new DatabaseSync(join(dirname(brain), "conversation_summaries.db"), {
      readOnly: true,
    });
    const names = db
      .prepare("PRAGMA table_info(conversation_summaries)")
      .all()
      .map((row) => row.name);
    const columns = ["conversation_id", "title", "workspace_uris", "parent_conversation_id"].filter(
      (name) => names.includes(name),
    );
    if (!columns.includes("conversation_id")) return all;
    for (const row of db
      .prepare("SELECT " + columns.join(",") + " FROM conversation_summaries")
      .iterate()) {
      if (!isSessionId(row.conversation_id)) continue;
      const item = get(row.conversation_id);
      if (typeof row.title === "string") item.title = row.title.trim();
      if (
        isSessionId(row.parent_conversation_id) &&
        row.parent_conversation_id !== row.conversation_id
      )
        item.parent = row.parent_conversation_id;
      const folders = typeof row.workspace_uris === "string" && parse(row.workspace_uris);
      if (Array.isArray(folders) && typeof folders[0] === "string") item.workspace = folders[0];
    }
  } catch {
    /* A missing or incompatible summary never hides a transcript. */
  }
  return all;
}

/** Share one pass over the terminal history and summaries across the whole brain. */
export class AntigravityIndex {
  #roots = new Map<string, { stamp: string; data: Promise<Map<string, Details>> }>();
  async load(brain: string) {
    const stamp = (
      await Promise.all(
        ["history.jsonl", "conversation_summaries.db", "conversation_summaries.db-wal"].map(
          async (name) => {
            const info = await stat(join(dirname(brain), name), { bigint: true }).catch(
              () => undefined,
            );
            return info && [info.ino, info.ctimeNs, info.size].join("/");
          },
        ),
      )
    ).join(",");
    let cached = this.#roots.get(brain);
    if (cached?.stamp !== stamp) this.#roots.set(brain, (cached = { stamp, data: details(brain) }));
    return cached.data;
  }
}

async function projectOf(workspace?: string) {
  if (!workspace) return;
  let folder = workspace;
  if (workspace.startsWith("file:")) {
    try {
      folder = fileURLToPath(workspace);
    } catch {
      return;
    }
  }
  if (folder === homedir() || folder === "~") return;
  return projectName((await repositoryAt(folder)) ?? folder);
}

export async function visitAntigravity(
  path: string,
  info: Details,
  sink: Sink,
  filters: {
    projects?: Readonly<Record<string, string>> | undefined;
    notMine: (text: string) => boolean;
    acceptsContext: (session: string, project: string | undefined, at: string) => boolean;
    allows: (session: string, time: number) => boolean;
  },
) {
  const { session } = conversation(path)!;
  const project =
    filters.projects?.[session] === undefined
      ? await projectOf(info.workspace)
      : projectName(filters.projects[session]);
  const source = {
    session,
    harness: antigravity.harness,
    ...(project && { project }),
    ...(info.parent && { helper: session }),
  };
  const prompts = new Map<string, number>();
  for (const digest of info.prompts) prompts.set(digest, (prompts.get(digest) ?? 0) + 1);
  let reply: { answering: string; answeringAt: string } | undefined;
  // The dialog result has no terminal row of its own. Slash commands and
  // expanded prompts still establish that a person is at this terminal.
  const interactive = !info.parent && (info.slash || info.prompts.length > 0);
  const context: { step: number; reply: typeof reply }[] = [];
  const pending: { id: string; at: string; question: string }[] = [];
  for await (const { line, end, size, whole } of lines(path, 0)) {
    const row = parse(line);
    const step = row?.step_index;
    if (Number.isSafeInteger(step)) {
      while (context.length && context.at(-1)!.step >= step) reply = context.pop()!.reply;
    }
    if (
      !row ||
      typeof row.created_at !== "string" ||
      row.source === "SYSTEM" ||
      row.source === "SYSTEM_SDK"
    )
      continue;
    const time = Date.parse(row.created_at);
    if (!Number.isFinite(time)) continue;
    const at = new Date(time).toISOString();
    // Rewinds reuse step_index, but append at a new byte offset.
    const id = `antigravity-${session}-${end - size - Number(whole)}`;
    const text = typeof row.content === "string" ? row.content : "";
    if (row.type === "USER_INPUT" && row.source === "USER_EXPLICIT") {
      pending.length = 0;
      if (Number.isSafeInteger(step)) context.push({ step, reply });
      const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(text)?.[1]?.trim();
      if (!request) continue;
      const digest = hash(request);
      const count = prompts.get(digest) ?? 0;
      if (count) prompts.set(digest, count - 1);
      if (count && !info.parent && !filters.notMine(request))
        await sink.entry({ ...source, id, at, kind: "typed", text: request, ...reply });
      else
        await sink.entry({ ...source, id, at, kind: "message", text: request, unattended: true });
      reply = undefined;
    } else if (row.type === "PLANNER_RESPONSE" && row.source === "MODEL") {
      if (text.trim()) {
        await sink.entry({ ...source, id, at, kind: "said", text });
        if (Number.isSafeInteger(step)) context.push({ step, reply });
        reply =
          filters.allows(session, time) && filters.acceptsContext(session, project, at)
            ? { answering: text, answeringAt: at }
            : undefined;
      }
      if (!Array.isArray(row.tool_calls)) continue;
      for (const [index, call] of row.tool_calls.entries()) {
        if (typeof call?.name !== "string" || !call.name) continue;
        const run = id + "-" + index;
        const input = call.args ?? call.arguments;
        const question =
          call.name === "ask_question" && Array.isArray(input?.questions)
            ? input.questions
                .flatMap((q: Row) => (typeof q?.question === "string" ? [q.question] : []))
                .join("\n")
            : "";
        pending.push({ id: run, at, question });
        await sink.entry({
          ...source,
          id: run,
          at,
          kind: "run",
          name: call.name,
          input,
          running: true,
        });
      }
    } else if (
      row.type === "GENERIC" ||
      row.type === "INVOKE_SUBAGENT" ||
      row.type === "ASK_QUESTION"
    ) {
      const call = pending.shift();
      if (!call) continue;
      const failed =
        row.status === "ERROR" ||
        row.status === "FAILED" ||
        (row.exit_code != null && Number(row.exit_code) !== 0);
      const answered = !!(
        call.question &&
        text.trim() &&
        !failed &&
        interactive &&
        filters.allows(session, Date.parse(call.at)) &&
        filters.acceptsContext(session, project, call.at)
      );
      await sink.result(call.id, { session, project, at, text, failed, answered });
      if (answered)
        await sink.entry({
          ...source,
          id,
          at,
          kind: "typed",
          text,
          answering: call.question,
          answeringAt: call.at,
        });
    }
  }
}

import { t3, t3Prompts, type T3Thread } from "./t3.ts";
import { existsSync, statSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { antigravity } from "./antigravity.ts";
import { hash } from "./history-info.ts";
import type { Sink } from "./history.ts";
import { isSessionId } from "./ids.ts";
import { itemIdPattern, projectName } from "./items.ts";
import { markLines } from "./lines.ts";
import { messageText } from "./long-message.ts";
import { type LogOptions, type NewMessage, lines, repositoryAt } from "./logs.ts";

// biome-ignore lint/suspicious/noExplicitAny: private transcript rows and tool arguments.
type Row = any;
function parse(line: string): Row {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

const timestamp = String.raw`[ \t]*(?:\d{4}-\d\d-\d\d[T ])?\d{1,2}:\d\d:\d\d(?:\.\d+)?(?:Z| ?[+-]\d\d:?\d\d| UTC)?[ \t]*`;
const created = new RegExp(`^Created At:${timestamp}\\r?\\n`);
const completed = new RegExp(
  `^Completed At:${timestamp}(?:\\r?\\n|$)|\\r?\\nCompleted At:${timestamp}(?:\\r?\\n)?$`,
);

function resultText(text: string) {
  const start = created.exec(text);
  if (!start) return text;
  const body = text.slice(start[0].length);
  const end = completed.exec(body);
  if (!end) return text;
  return end.index === 0 ? body.slice(end[0].length) : body.slice(0, end.index);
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

/** Read one history tail per brain, even when many conversations are waiting. */
async function terminalUpdates(brain: string, offset?: number) {
  const path = join(dirname(brain), "history.jsonl");
  const sessions = new Set<string>();
  try {
    const size = (await stat(path)).size;
    if (offset === undefined || size === offset) return { end: size, sessions };
    if (offset) {
      const file = await open(path, "r");
      try {
        const last = Buffer.alloc(1);
        await file.read(last, 0, 1, offset - 1);
        // Replaced file, or a partial row at watcher startup.
        if (size < offset || last[0] !== 10) offset = 0;
      } finally {
        await file.close();
      }
    }
    for await (const { line, end, whole } of lines(path, offset)) {
      const id = parse(line)?.conversationId;
      if (isSessionId(id)) sessions.add(id);
      if (whole || isSessionId(id)) offset = end;
    }
    return { end: offset, sessions };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { end: 0, sessions };
    throw error;
  }
}

export interface TerminalPositions {
  history: Record<string, number>;
  retry: Record<string, number>;
}

/** A hook can advance through model output while a request awaits its terminal
 * row. Only a change in that conversation's history reopens the earlier bytes. */
export class TerminalLook {
  #updates = new Map<string, Set<string>>();
  #last?: TerminalPositions;
  #next: TerminalPositions = { history: {}, retry: {} };

  constructor(last?: TerminalPositions) {
    this.#last = last;
  }

  async from(path: string, done: number) {
    const log = conversation(path);
    if (!log) return done;
    const { brain, session } = log;
    if (!this.#updates.has(brain)) {
      const { end, sessions } = await terminalUpdates(brain, this.#last?.history[brain]);
      this.#next.history[brain] = end;
      this.#updates.set(brain, sessions);
    }
    const prior = this.#last?.retry[path];
    if (prior === undefined) return done;
    if (this.#updates.get(brain)!.has(session)) return Math.min(done, prior);
    this.retry(path, prior);
    return done;
  }

  retry(path: string, offset: number) {
    this.#next.retry[path] = Math.min(this.#next.retry[path] ?? offset, offset);
  }

  positions(complete: boolean) {
    if (!complete && this.#last) {
      // A missing log may have had a terminal event during this scan.
      for (const [path, offset] of Object.entries(this.#last.retry)) this.retry(path, offset);
      Object.assign(this.#next.history, this.#last.history);
    }
    return Object.keys(this.#next.retry).length ? this.#next : undefined;
  }
}

/** Terminal history may arrive after the last write to the transcript.
 * Follow complete lines and notify only the conversations named in them. */
export function terminalChanges(
  brain: string,
  changed: (path: string) => void,
  failed: (error: Error) => void,
) {
  const path = join(dirname(brain), "history.jsonl");
  let offset = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  let work = Promise.resolve();
  async function scan() {
    const updates = await terminalUpdates(brain, offset);
    offset = updates.end;
    for (const session of updates.sessions)
      changed(join(brain, session, ".system_generated/logs/transcript_full.jsonl"));
  }
  return (name: string | null) => {
    if (name !== null && name !== "history.jsonl") return;
    work = work.then(scan).catch(failed);
  };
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

type Reply = { answering: string; answeringAt: string };
type Call = { id: string; at: string; question: string };
interface Step {
  index: number;
  end: number;
  reply: Reply | undefined;
  pending: Call[];
  choice: boolean;
  message?: NewMessage;
}

export async function visitAntigravity(
  path: string,
  info: Details,
  sink: Sink,
  filters: {
    t3Sessions?: Map<string, T3Thread>;
    decisions?: {
      reached(end: number): void;
      awaitingTerminal?: (offset: number) => void;
      steps: Step[];
      removed: Map<NewMessage, string>;
      from: number;
    };
    projects?: Readonly<Record<string, string>> | undefined;
    notMine: (text: string) => boolean;
    acceptsContext: (session: string, project: string | undefined, at: string) => boolean;
    allows: (session: string, time: number) => boolean;
  },
) {
  const { session } = conversation(path)!;
  const t3Prompt = t3Prompts();
  const thread = (filters.t3Sessions ?? t3().sessions).get(session);
  const project =
    filters.projects?.[session] === undefined
      ? (thread?.project ?? (await projectOf(info.workspace)))
      : projectName(filters.projects[session]);
  const source = {
    session,
    harness: antigravity.harness,
    ...(project && { project }),
    ...(info.parent && { helper: session }),
  };
  const prompts = new Map<string, number>();
  for (const digest of info.prompts) prompts.set(digest, (prompts.get(digest) ?? 0) + 1);
  let reply: Reply | undefined;
  let awaitingHistory = false;
  // The dialog result has no terminal row of its own. Slash commands and
  // expanded prompts still establish that a person is at this terminal.
  const interactive = !info.parent && (info.slash || info.prompts.length > 0);
  const context: { step: number; reply: typeof reply }[] = [];
  let pending: Call[] = [];
  for await (const { line, end, size, whole } of lines(path, 0)) {
    if (filters.decisions) {
      if (!whole) break;
      if (!awaitingHistory || filters.decisions.awaitingTerminal) filters.decisions.reached(end);
    }
    const row = parse(line);
    const step = row?.step_index;
    if (!filters.decisions && Number.isSafeInteger(step)) {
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
    if (filters.decisions) {
      if (!Number.isSafeInteger(row.step_index) || row.step_index < 0) continue;
      const { steps, removed, from } = filters.decisions;
      while (steps.length && steps.at(-1)!.index >= row.step_index) {
        const prior = steps.pop()!;
        ({ reply, pending } = prior);
        if (prior.message && end > from && filters.allows(session, time))
          removed.set(prior.message, at);
      }
      steps.push({
        index: row.step_index,
        end,
        reply,
        pending: pending.slice(),
        choice: row.type !== "USER_INPUT",
      });
    }
    // Rewinds reuse step_index, but append at a new byte offset.
    const key = `antigravity-${session}-${end - size - Number(whole)}`;
    // Reserve room for ids derived from this one (readings and decisions).
    const id = itemIdPattern.test(key) && key.length <= 96 ? key : "antigravity-" + hash(key);
    let text = typeof row.content === "string" ? row.content : "";
    if (row.type === "USER_INPUT" && row.source === "USER_EXPLICIT") {
      pending.length = 0;
      if (!filters.decisions && Number.isSafeInteger(step)) context.push({ step, reply });
      const raw = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(text)?.[1]?.trim();
      const prompt =
        raw && (thread || !interactive) ? t3Prompt(thread, raw, row.created_at) : undefined;
      const request = prompt?.text ?? raw;
      if (!request) {
        reply = undefined;
        continue;
      }
      const digest = hash(request);
      const count = prompts.get(digest) ?? 0;
      if (count) prompts.set(digest, count - 1);
      else if (
        prompt?.typed === undefined &&
        filters.decisions &&
        !awaitingHistory &&
        end > filters.decisions.from
      ) {
        // Terminal history may be flushed after the transcript. Recheck
        // from this row on the next scan, even if only history changed.
        awaitingHistory = true;
        (filters.decisions.awaitingTerminal ?? filters.decisions.reached)(end - size - 1);
      }
      if ((prompt?.typed ?? count) && !info.parent && !filters.notMine(request))
        await sink.entry({ ...source, id, at, kind: "typed", text: request, ...reply });
      else
        await sink.entry({ ...source, id, at, kind: "message", text: request, unattended: true });
      reply = undefined;
    } else if (row.type === "PLANNER_RESPONSE" && row.source === "MODEL") {
      if (text.trim()) {
        await sink.entry({ ...source, id, at, kind: "said", text });
        if (!filters.decisions && Number.isSafeInteger(step)) context.push({ step, reply });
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
      text = resultText(text);
      const failed =
        row.status === "ERROR" ||
        row.status === "FAILED" ||
        (row.exit_code != null && Number(row.exit_code) !== 0);
      const answered = !!(
        call.question &&
        (!filters.decisions ||
          row.source === "MODEL" ||
          row.source === "TOOL" ||
          row.source === "USER_EXPLICIT") &&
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

/** Replay the active branch. A rewind restores the context before the reused
 * step, including any question still waiting for its answer. History retains
 * every version and gives each one a stable byte-based identity. */
export async function antigravityMessages(
  path: string,
  from: number,
  options: LogOptions,
  reached: (end: number) => void,
) {
  const found = conversation(path);
  if (!found || options.withoutTerminal) return [];
  const { brain, session } = found;
  // A hook usually sees only model output or tool activity. Don't replay
  // the transcript or load the terminal index unless a new prompt or
  // possible answer calls for the preceding context.
  if (from && !options.rewound) {
    let candidate = false;
    for await (const { line, whole, end } of lines(path, from)) {
      if (!whole) break;
      const type = parse(line)?.type;
      if (type === "USER_INPUT" || type === "ASK_QUESTION" || type === "GENERIC") {
        candidate = true;
        break;
      }
      reached(end);
    }
    if (!candidate) return [];
  }
  const index = options.known
    ? (options.known.antigravity ??= new AntigravityIndex())
    : new AntigravityIndex();
  const t3Sessions = options.t3Sessions ?? t3().sessions;
  const thread = t3Sessions.get(session);
  const info = (await index.load(brain)).get(session) ?? { prompts: [] };
  if ((!thread && !info.prompts.length && !info.slash) || info.parent) {
    if (options.awaitingTerminal) {
      if (!info?.parent) options.awaitingTerminal(from);
      reached((await stat(path)).size);
    }
    return [];
  }
  if (from && (await stat(path)).size === from) return [];
  const steps: Step[] = [];
  const removed = new Map<NewMessage, string>();
  const allows = options.allows ?? (() => true);
  await visitAntigravity(
    path,
    info,
    {
      result() {},
      entry(entry) {
        if (
          entry.kind !== "typed" ||
          entry.at < (options.since ?? "") ||
          !allows(session, Date.parse(entry.at)) ||
          options.notMine?.(entry.text)
        )
          return;
        const step = steps.at(-1)!;
        const { id, project, answering, answeringAt } = entry;
        const { cut, ...body } = messageText(
          step.choice ? markLines("[picked]", entry.text) : entry.text,
          "",
        );
        step.message = {
          id,
          session,
          agent: "antigravity",
          kind: "message",
          saidAt: entry.at,
          ...body,
          ...(project && { project }),
          ...((thread?.title || info.title) && { title: thread?.title || info.title }),
          ...(answering && answeringAt && { answering, answeringAt }),
          ...(cut && { pointer: `Antigravity CLI session ${session}, step ${step.index}` }),
        };
      },
    },
    {
      t3Sessions,
      projects: options.projects,
      allows,
      acceptsContext: options.acceptsContext ?? (() => true),
      notMine: options.notMine ?? (() => false),
      // T3 attribution can arrive without any terminal history write.
      decisions: {
        reached,
        steps,
        removed,
        from,
        awaitingTerminal: thread ? undefined : options.awaitingTerminal,
      },
    },
  );
  for (const [message, at] of removed) await options.rewound?.(message.id, at, message);
  return steps.flatMap(({ end, message, choice }) =>
    end > from && message
      ? [{ message, way: choice ? ("dialog" as const) : ("typed" as const), terminal: true }]
      : [],
  );
}

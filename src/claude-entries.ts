import { basename, dirname } from "node:path";
import { type Entry, type Run, wholeResult } from "./entries.ts";
import { find, type LogOptions, scanLogs } from "./logs.ts";
import { toolInputs } from "./mcp.ts";
import { notMine } from "./not-mine.ts";

// biome-ignore lint/suspicious/noExplicitAny: Claude's private JSONL rows, as in logs.ts.
type Row = any;

function textOf(content: Row): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) =>
      block?.type === "text" && typeof block.text === "string" ? [block.text] : [],
    )
    .join("\n");
}

interface Result {
  at: string;
  failed: boolean;
  content: Row;
  answered: boolean;
}

const memoryTools = new Set(Object.keys(toolInputs()));

function memoryCall(name: string, input: Row) {
  if (name.startsWith("mcp__"))
    return (
      /^mcp__grove[-_]?memory__/i.test(name) ||
      memoryTools.has(name.slice(name.lastIndexOf("__") + 2))
    );
  if (name !== "Bash" || typeof input?.command !== "string") return false;
  // Both forms printed by sessionHelp, including quoted paths and settings prefixes.
  const command: string = input.command;
  if (/(?:^|[\s/;&|('"`])grovememory(?:\.[jt]s)?['"]?\s+['"]?session\b/.test(command)) return true;
  for (const match of command.matchAll(/(?:^|[\s/'"])session\.[jt]s['"]?\s+['"]?(\w+)/g))
    if (memoryTools.has(match[1]!)) return true;
  return false;
}

function finish(run: Run, result: Result): Run | undefined {
  if (run.name === "AskUserQuestion" && result.answered) return;
  const done = {
    ...run,
    running: false as const,
    failed: result.failed,
    durationMs: Date.parse(result.at) - Date.parse(run.at),
  };
  if (memoryCall(run.name, run.input)) return done;
  const text = textOf(result.content);
  if (text.length <= 1100) return { ...done, result: text };
  const first = text.slice(0, 700).replace(/[\uD800-\uDBFF]$/, "");
  const last = text.slice(-400).replace(/^[\uDC00-\uDFFF]/, "");
  return { ...done, result: first + last, [wholeResult]: text };
}

type Options = Pick<LogOptions, "projects" | "notMine" | "withoutTerminal" | "nowCalled">;

/** Read Claude project folders, including helper logs. The returned texts are private and unredacted. */
export async function claudeEntries(folders: string[], options: Options = {}): Promise<Entry[]> {
  const { files } = await scanLogs(folders, undefined, true);
  const entries = new Map<string, Entry>();
  const titles = new Map<string, string>();
  const unattended = new Set<string>();
  const results = new Map<string, Result>();
  const parts = files.map((path) => {
    const helper =
      basename(dirname(path)) === "subagents"
        ? basename(path, ".jsonl").slice("agent-".length)
        : undefined;
    async function observe(row: Row, project: () => Promise<string | undefined>) {
      const session = row.forkedFrom?.sessionId ?? row.sessionId;
      if (!session) return;
      if (row.type === "custom-title" && typeof row.customTitle === "string") {
        titles.set(session, row.customTitle.trim().toWellFormed());
        return;
      }
      if (
        !helper &&
        (row.promptSource === "sdk" || row.isNonInteractiveSession || row.isNonInteractive)
      )
        unattended.add(session);
      const queued = row.type === "attachment" && row.attachment?.type === "queued_command";
      const marks = queued ? row.attachment : row;
      const content = queued ? marks.prompt : row.message?.content;
      const time = new Date(row.sentAtMs ?? row.timestamp);
      if (!row.uuid || !Number.isFinite(time.getTime())) return;
      const at = time.toISOString();
      const source = {
        session,
        at,
        harness: "claude-code",
        ...(helper && { helper: row.agentId ?? helper }),
      };
      if (row.type === "assistant" && Array.isArray(content)) {
        if (row.message.model === "<synthetic>" && !row.isApiErrorMessage) return;
        for (const [index, block] of content.entries()) {
          if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
            const id = `claude-said-${row.uuid}-${index}`;
            if (!entries.has(id))
              entries.set(id, {
                ...source,
                id,
                project: await project(),
                kind: "said",
                text: block.text,
              });
          } else if (block.type === "tool_use" && block.id && block.name) {
            const id = `claude-run-${block.id}`;
            if (!entries.has(id))
              entries.set(id, {
                ...source,
                id,
                project: await project(),
                kind: "run",
                name: block.name,
                input: block.input,
                running: true,
              });
          }
        }
        return;
      }
      if (!queued && row.type !== "user") return;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type !== "tool_result" || !block.tool_use_id) continue;
          results.set(`claude-run-${block.tool_use_id}`, {
            at,
            failed: block.is_error === true,
            content: block.content,
            answered: !!row.toolUseResult?.answers && !!row.toolUseResult?.questions,
          });
        }
      }
      const origin = marks.origin?.kind;
      if (origin !== "peer" && !(helper || row.promptSource === "sdk" || unattended.has(session)))
        return;
      if ((marks.isMeta && origin !== "peer") || origin === "task-notification") return;
      const text = textOf(content);
      const id = `claude-${row.uuid}`;
      if (text.trim() && !entries.has(id))
        entries.set(id, { ...source, id, project: await project(), kind: "message", text });
    }
    return { path, start: 0, from: 0, helper: !!helper, observe };
  });
  const filters = { ...options, notMine: options.notMine ?? (await notMine()) };
  for await (const { message } of find(parts, filters, () => {})) {
    if (message.agent !== "claude-code") continue;
    const { id, saidAt: at, session, project, text, answering, answeringAt, model } = message;
    entries.set(id, {
      id,
      at,
      session,
      project,
      harness: "claude-code",
      kind: "typed",
      text,
      answering,
      answeringAt,
      model,
    });
  }

  // Titles, SDK marks and results can come after the row, even in another copy.
  const history: Entry[] = [];
  for (let entry of entries.values()) {
    const result = results.get(entry.id);
    if (entry.kind === "run" && result) {
      const done = finish(entry, result);
      if (!done) continue;
      entry = done;
    }
    const title = titles.get(entry.session);
    if (title) entry.title = title;
    if (unattended.has(entry.session)) {
      entry.unattended = true;
      if (entry.kind === "typed") entry = { ...entry, kind: "message" };
    }
    history.push(entry);
  }
  return history.sort((a, b) => a.at.localeCompare(b.at));
}

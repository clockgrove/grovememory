import { type Entry } from "./entries.ts";
import { find, type LogOptions, scanLogs } from "./logs.ts";
import { finish, visit, type Sink, type Result, type Options } from "./history.ts";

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

/** Read Claude project folders, including helper logs. The returned texts are private and unredacted. */
export async function claudeEntries(folders: string[], options: Options = {}): Promise<Entry[]> {
  const { files } = await scanLogs(folders, undefined, true);
  const entries = new Map<string, Entry>();
  const titles = new Map<string, string>();
  const unattended = new Set<string>();
  const typedIn = new Set<string>();
  const results = new Map<string, Result>();
  await visitClaude(files, options, {
    title(session, title) {
      titles.set(session, title);
    },
    mark(session) {
      unattended.add(session);
    },
    unattended: (session) => unattended.has(session),
    async entry(entry) {
      if (entry.kind === "typed") typedIn.add(entry.session);
      if (entry.kind === "typed" || !entries.has(entry.id)) entries.set(entry.id, entry);
    },
    async result(id, result) {
      results.set(id, result);
    },
  });

  // Titles, SDK marks and results can come after the row, even in another copy.
  const history: Entry[] = [];
  for (let entry of entries.values()) {
    const result = results.get(entry.id);
    if (entry.kind === "run" && result) {
      if (entry.name === "AskUserQuestion" && result.answered) continue;
      entry = finish(entry, result);
    }
    const title = titles.get(entry.session);
    if (title) entry.title = title;
    if (unattended.has(entry.session) && !typedIn.has(entry.session)) entry.unattended = true;
    history.push(entry);
  }
  return history.sort((a, b) => a.at.localeCompare(b.at));
}

/** The store consumes each row before the reader advances, including both halves of a call. */
export async function visitClaude(
  files: string[],
  options: Options & Pick<LogOptions, "allows">,
  sink: Sink & {
    title(session: string, title: string, time?: number): void | Promise<void>;
    mark(session: string): void | Promise<void>;
    unattended(session: string): boolean;
    skippedCall?(id: string): Promise<void>;
  },
  /** For the store: where to read on from in the one log given, and who hears where it ended. */
  from: Partial<
    Pick<Parameters<typeof find>[0][number], "start" | "from" | "resume" | "ended">
  > = {},
) {
  const parts = files.map((path) => {
    // An agent that a workflow started has its log in `subagents/workflows/<run>/`.
    const helper = /[/\\]subagents[/\\](?:workflows[/\\][^/\\]+[/\\])?agent-([^/\\]+)\.jsonl$/.exec(
      path,
    )?.[1];
    async function observe(row: Row, project: () => Promise<string | undefined>) {
      const session = row.forkedFrom?.sessionId ?? row.sessionId;
      if (typeof session !== "string" || !session) return;
      if (row.type === "custom-title" && typeof row.customTitle === "string") {
        await sink.title(
          session,
          row.customTitle.trim().toWellFormed(),
          new Date(row.sentAtMs ?? row.timestamp).getTime(),
        );
        return;
      }
      // What a person types from their phone or the desktop app has the source "sdk" too.
      if (
        !helper &&
        row.origin?.kind !== "human" &&
        (row.promptSource === "sdk" || row.isNonInteractiveSession || row.isNonInteractive)
      )
        await sink.mark(session);
      const queued = row.type === "attachment" && row.attachment?.type === "queued_command";
      const marks = queued ? row.attachment : row;
      const content = queued ? marks.prompt : row.message?.content;
      const time = new Date(row.sentAtMs ?? row.timestamp);
      if (typeof row.uuid !== "string" || !row.uuid || !Number.isFinite(time.getTime())) return;
      const at = time.toISOString();
      const source = {
        session,
        at,
        harness: "claude-code",
        ...(helper && {
          helper: row.agentId && typeof row.agentId === "string" ? row.agentId : helper,
        }),
      };
      if (row.type === "assistant" && Array.isArray(content)) {
        if (row.message.model === "<synthetic>" && !row.isApiErrorMessage) return;
        for (const [index, block] of content.entries()) {
          if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
            const id = `claude-said-${row.uuid}-${index}`;
            await sink.entry({
              ...source,
              id,
              project: await project(),
              kind: "said",
              text: block.text,
            });
          } else if (
            block?.type === "tool_use" &&
            typeof block.id === "string" &&
            block.id &&
            typeof block.name === "string" &&
            block.name
          ) {
            const id = `claude-run-${block.id}`;
            await sink.entry({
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
          if (
            block?.type !== "tool_result" ||
            typeof block.tool_use_id !== "string" ||
            !block.tool_use_id
          )
            continue;
          await sink.result(`claude-run-${block.tool_use_id}`, {
            session,
            project: sink.historyStore ? await project() : undefined,
            at,
            failed: block.is_error === true,
            text: textOf(block.content),
            answered: !!row.toolUseResult?.answers && !!row.toolUseResult?.questions,
          });
        }
      }
      const origin = marks.origin?.kind;
      if (sink.historyStore && origin === "human" && !helper) return;
      if (origin !== "peer" && !(helper || row.promptSource === "sdk" || sink.unattended(session)))
        return;
      if ((marks.isMeta && origin !== "peer") || origin === "task-notification") return;
      const text = textOf(content);
      const id = `claude-${row.uuid}`;
      if (text.trim())
        await sink.entry({ ...source, id, project: await project(), kind: "message", text });
    }
    const { skippedCall } = sink;
    return {
      path,
      start: 0,
      from: 0,
      helper: !!helper,
      observe,
      historyStore: sink.historyStore,
      skippedCall: skippedCall && ((id: string) => skippedCall(`claude-run-${id}`)),
      ...from,
    };
  });
  await visit(parts, options, "claude-code", sink);
}

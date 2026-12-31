import { basename, dirname, join } from "node:path";
import { History, type Options, type Sink } from "./history.ts";
import { lines, scanLogs, unavailableFolder } from "./logs.ts";

// biome-ignore lint/suspicious/noExplicitAny: private rollout payloads.
type Row = any;

function textOf(content: Row) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) =>
      ["input_text", "output_text", "text"].includes(block?.type) && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("\n");
}

function argumentsOf(value: unknown) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export async function* codexTitles(home: string) {
  try {
    for await (const { line } of lines(join(home, "session_index.jsonl"), 0)) {
      let row: Row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof row?.id === "string" && typeof row.thread_name === "string")
        yield {
          session: row.id as string,
          title: row.thread_name.trim().toWellFormed() as string,
          at: Date.parse(row.updated_at),
        };
    }
  } catch (error) {
    if (!unavailableFolder(error)) throw error;
  }
}

export function codexHome(path: string) {
  const folder = dirname(path);
  const sessions = join(folder, "../../..");
  return basename(sessions) === "sessions" ? dirname(sessions) : folder;
}

/** Private, unredacted history from Codex sessions folders or rollout directories. */
export async function codexEntries(folders: string[], options: Options = {}) {
  const { files } = await scanLogs(folders, undefined, false, true);
  const history = new History();
  const homes = new Set<string>();
  const parts = files
    .filter((path) => basename(path) !== "session_index.jsonl")
    .map((path) => {
      homes.add(codexHome(path));
      return codexPart(path, history);
    });
  for (const home of homes)
    for await (const { session, title } of codexTitles(home)) history.titles.set(session, title);
  return history.read(parts, options, "codex");
}

export function codexPart(path: string, sink: Sink) {
  async function observe(row: Row, project: () => Promise<string | undefined>) {
    const { sessionId: session, event, helper, unattended } = row;
    const time = new Date(event?.timestamp ?? row.timestamp);
    if (!Number.isFinite(time.getTime())) return;
    const at = time.toISOString();
    const source = {
      session,
      at,
      harness: "codex",
      ...(helper && { helper }),
      ...(unattended && { unattended }),
    };
    if (row.type === "user") {
      const text = row.message.content[0].text;
      if (text.trim())
        await sink.entry(
          {
            ...source,
            id: "codex-" + row.uuid,
            project: await project(),
            kind: "message",
            text,
          },
          row,
        );
      return;
    }
    const item = event.payload;
    if (!item) return;
    const call = typeof item.call_id === "string" ? item.call_id : undefined;
    const id = `codex-run-${session}-${call}`;
    switch (item.type) {
      case "function_call":
      case "custom_tool_call":
        if (call && typeof item.name === "string" && item.name)
          await sink.entry(
            {
              ...source,
              project: await project(),
              id,
              kind: "run",
              name: item.name,
              input: item.type === "function_call" ? argumentsOf(item.arguments) : item.input,
              running: true,
            },
            row,
          );
        return;
      case "function_call_output":
      case "custom_tool_call_output": {
        const text = textOf(item.output);
        if (call)
          await sink.result(
            id,
            {
              session,
              project: sink.historyStore ? await project() : undefined,
              at,
              text,
              failed: item.is_error === true || item.status === "failed",
            },
            row,
          );
        return;
      }
      case "message":
      case "agent_message": {
        if (item.type === "message" && item.role !== "assistant") return;
        const kind = item.type === "message" ? "said" : "message";
        const text = textOf(item.content);
        const key =
          item.id ?? (event.ordinal != null ? `ordinal-${event.ordinal}` : `${at}-${row.offset}`);
        if (text.trim())
          await sink.entry(
            {
              ...source,
              id: `codex-${kind}-${session}-${key}`,
              project: await project(),
              kind,
              text,
            },
            row,
          );
      }
    }
  }
  return {
    path,
    historyStore: sink.historyStore,
    start: 0,
    from: 0,
    history: { harness: "codex" as const, fallback: sink.fallback, observe },
  };
}

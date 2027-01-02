import { homedir } from "node:os";
import { piHeader, piCopy } from "./pi.ts";
import { hash } from "./history-info.ts";
import type { Sink } from "./history.ts";
import { projectName } from "./items.ts";
import { lines, repositoryAt } from "./logs.ts";

// biome-ignore lint/suspicious/noExplicitAny: Pi message parts and extension data vary by role.
type Row = any;

type Filters = {
  projects?: Readonly<Record<string, string>> | undefined;
  notMine(text: string): boolean;
  acceptsContext(session: string, project: string | undefined, at: string): boolean;
  allows(session: string, time: number): boolean;
};

function body(content: Row) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n");
}

export async function visitPi(
  path: string,
  sink: Sink & { title(session: string, value: string, time: number): void },
  filters: Filters,
) {
  let session = "";
  let project = "";
  let forked = NaN;
  let first = true;
  let named = false;
  const marked = new Set<string>();
  const calls = new Map<string, string>();
  const seen = new Set<string>();
  for await (const { line } of lines(path, 0)) {
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!session) {
      if (!piHeader(row)) return;
      session = row.id;
      const override = filters.projects?.[session];
      project = projectName(
        override ?? (row.cwd === homedir() ? "" : ((await repositoryAt(row.cwd)) ?? row.cwd)),
      );
      const copy = piCopy(row);
      if (copy) forked = Date.parse(copy.until);
      continue;
    }
    const time = Date.parse(row?.timestamp);
    if (!Number.isFinite(time) || typeof row.id !== "string" || seen.has(row.id)) continue;
    seen.add(row.id);
    const at = new Date(time).toISOString();
    // The file already lists every branch. Carry the marker down its own branch only.
    const unattended = marked.has(row.parentId);
    if (row.type !== "message") {
      if (unattended || (row.type === "custom" && row.customType === "grovememory-unattended"))
        marked.add(row.id);
      if (
        row.type === "session_info" &&
        typeof row.name === "string" &&
        row.name.trim() &&
        filters.allows(session, time) &&
        filters.acceptsContext(session, project, at)
      ) {
        named = true;
        sink.title(session, row.name, time);
      }
      continue;
    }
    const message = row.message;
    if (!message) continue;
    if (unattended && message.role !== "user") marked.add(row.id);
    // A fork preserves the ids and timestamps of entries before its new header.
    if (time < forked) continue;
    const id = "pi-" + hash(JSON.stringify([session, row.id, at]));
    const source = { id, session, harness: "pi", at, ...(project && { project }) };
    const text = body(message.content);
    if (message.role === "user" && text) {
      const automated = unattended || filters.notMine(text);
      if (
        first &&
        !named &&
        filters.allows(session, time) &&
        filters.acceptsContext(session, project, at)
      )
        sink.title(session, text, time);
      first = false;
      await sink.entry(
        automated
          ? { ...source, kind: "message", unattended: true, text }
          : { ...source, kind: "typed", text },
      );
    } else if (message.role === "assistant") {
      if (text) await sink.entry({ ...source, kind: "said", text });
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content) {
        if (
          part?.type !== "toolCall" ||
          typeof part.id !== "string" ||
          typeof part.name !== "string"
        )
          continue;
        const call = id + "-" + hash(part.id).slice(0, 24);
        calls.set(part.id, call);
        await sink.entry({
          ...source,
          id: call,
          kind: "run",
          name: part.name,
          input: part.arguments,
          running: true,
        });
      }
    } else if (message.role === "toolResult") {
      const call = calls.get(message.toolCallId);
      if (call) await sink.result(call, { session, project, at, text, failed: !!message.isError });
    } else if (message.role === "bashExecution" && typeof message.command === "string") {
      await sink.entry({
        ...source,
        kind: "run",
        name: "bash",
        input: { command: message.command },
        running: true,
      });
      await sink.result(id, {
        session,
        project,
        at,
        text: typeof message.output === "string" ? message.output : "",
        failed: !!message.cancelled || !!message.exitCode,
      });
    }
  }
}

import { homedir } from "node:os";
import { dirname } from "node:path";
import { piHeader, piCopy, piTranscript } from "./pi.ts";
import { hash } from "./history-info.ts";
import type { Sink } from "./history.ts";
import { projectName } from "./items.ts";
import { answeringOf, lines, repositoryAt } from "./logs.ts";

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

// Pi expands attachments and skills into leading blocks in the user message.
function prompt(text: string) {
  return text.replace(
    /^(?:<(file|skill) name="[^"]*"(?: location="[^"]*")?>[\s\S]*?<\/\1>\s*)+/,
    "",
  );
}

// A copied row keeps its id and time through every generation. Look up parents
// by validated session id, never by opening the path supplied in a transcript.
async function parentCopy(folder: string, session: string) {
  const path = (await piTranscript(session, folder)) ?? (await piTranscript(session));
  if (!path) return;
  for await (const { line } of lines(path, 0, false, 8192)) {
    const copy = piCopy(JSON.parse(line));
    return copy?.session === session ? copy : undefined;
  }
}

async function lineage(path: string, header: Row) {
  const copies = [];
  const seen = new Set([header.id]);
  let copy = piCopy(header);
  while (copy && !seen.has(copy.of)) {
    copies.push(copy);
    seen.add(copy.of);
    copy = await parentCopy(dirname(path), copy.of).catch(() => undefined);
  }
  return copies;
}

export async function visitPi(
  path: string,
  sink: Sink & { title(session: string, value: string, time: number): void },
  filters: Filters,
) {
  let session = "";
  let project = "";
  let copies: Awaited<ReturnType<typeof lineage>> = [];
  const replies = new Map<string, { session: string; at: string; text: string; model?: string }>();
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
      copies = await lineage(path, row);
      continue;
    }
    const time = Date.parse(row?.timestamp);
    if (!Number.isFinite(time) || typeof row.id !== "string" || seen.has(row.id)) continue;
    seen.add(row.id);
    const at = new Date(time).toISOString();
    // The file already lists every branch. Carry the marker down its own branch only.
    const unattended = marked.has(row.parentId);
    const reply = replies.get(row.parentId);
    if (reply && row.message?.role !== "user") replies.set(row.id, reply);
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
    // Submit the same identity from either file. The store coalesces duplicates
    // and can still index the original's rows when only the fork survives.
    let owner = session;
    for (const copy of copies) {
      if (at >= copy.until) break;
      owner = copy.of;
    }
    const id = "pi-" + hash(JSON.stringify([owner, row.id, at]));
    const source = { id, session: owner, harness: "pi", at, ...(project && { project }) };
    const raw = body(message.content);
    const text = message.role === "user" ? prompt(raw) : raw;
    if (message.role === "user" && text) {
      const automated =
        unattended || filters.notMine(raw) || (raw !== text && filters.notMine(text));
      if (
        owner === session &&
        first &&
        !named &&
        filters.allows(session, time) &&
        filters.acceptsContext(session, project, at)
      )
        sink.title(session, text, time);
      if (owner === session) first = false;
      const context =
        !automated &&
        reply &&
        filters.allows(reply.session, Date.parse(reply.at)) &&
        filters.acceptsContext(reply.session, project, reply.at)
          ? reply
          : undefined;
      await sink.entry(
        automated
          ? { ...source, kind: "message", unattended: true, text }
          : { ...source, kind: "typed", text, ...(context && answeringOf(context)) },
        context && context.session !== owner ? { answeringSession: context.session } : undefined,
      );
    } else if (message.role === "assistant") {
      if (text) {
        replies.set(row.id, {
          session: owner,
          at,
          text,
          ...(typeof message.model === "string" && { model: message.model }),
        });
        await sink.entry({ ...source, kind: "said", text });
      }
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
      if (call)
        await sink.result(call, { session: owner, project, at, text, failed: !!message.isError });
    } else if (message.role === "bashExecution" && typeof message.command === "string") {
      await sink.entry({
        ...source,
        kind: "run",
        name: "bash",
        input: { command: message.command },
        running: true,
      });
      await sink.result(id, {
        session: owner,
        project,
        at,
        text: typeof message.output === "string" ? message.output : "",
        failed: !!message.cancelled || !!message.exitCode,
      });
    }
  }
}

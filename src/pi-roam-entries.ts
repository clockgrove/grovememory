import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import { hash } from "./history-info.ts";
import type { Sink } from "./history.ts";
import { projectName } from "./items.ts";
import { repositoryAt } from "./logs.ts";
import { entries, piRoot, snapshot, type PiJob } from "./pi-roam.ts";

const part = z.object({
  type: z.string(),
  text: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  arguments: z.unknown().optional(),
});
const message = z.object({
  role: z.string(),
  timestamp: z.number().optional(),
  content: z.union([z.string(), z.array(part)]).optional(),
  toolCallId: z.string().optional(),
  isError: z.boolean().optional(),
});
const record = z.object({
  kind: z.string(),
  model: z.array(message).optional(),
  data: z.unknown().optional(),
});
const input = z.object({
  author: z.object({ kind: z.string(), person: z.string().optional(), name: z.string() }),
  chat: z.unknown().optional(),
  mentions: z.array(z.object({ blocks: z.int().nonnegative() })).optional(),
});
const words = (parts: z.infer<typeof part>[]) =>
  parts.flatMap((p) => (p.type === "text" && p.text ? [p.text] : [])).join("\n");

async function project(folder: string) {
  if (!folder || folder === "~" || resolve(folder) === homedir()) return "";
  const scratch = join(dirname(piRoot()), "scratch");
  if (resolve(folder) === scratch || resolve(folder).startsWith(scratch + sep)) return "";
  return projectName((await repositoryAt(folder)) ?? folder);
}

export async function visitPi(path: string, { info, version }: PiJob, sink: Sink) {
  return snapshot(path, version, [entries], async (db) => {
    const projects = new Map<string, string>();
    const titles = new Map<string, { value: string; at: number }>();
    const rows = db.prepare(
      `SELECT id,conversation_id,record FROM "${entries}" ORDER BY commit_seq,id`,
    );
    for (const row of rows.iterate()) {
      const thread = info.threads.get(String(row.conversation_id));
      if (!thread) continue;
      const parsed = record.parse(JSON.parse(String(row.record)));
      if (!parsed.model) continue;
      const { session, folder, helper, title, activity } = thread;
      if (!projects.has(folder)) projects.set(folder, await project(folder));
      const call = (id: string) => hash(JSON.stringify(["pi-roam", session, "call", id]));
      for (const [index, m] of parsed.model.entries()) {
        if (m.role === "system") continue;
        const time = m.timestamp ?? activity;
        const at = new Date(time).toISOString();
        const source = {
          session,
          helper,
          at,
          project: projects.get(folder)!,
          harness: "pi-roam",
          id: hash(JSON.stringify(["pi-roam", session, row.id, index])),
        };
        const parts =
          typeof m.content === "string" ? [{ type: "text", text: m.content }] : (m.content ?? []);
        if (m.role === "user") {
          const authored =
            parsed.kind === "pi.harness.input" ||
            (parsed.data as { harness?: string } | null)?.harness === "drawn";
          const data = authored ? input.parse(parsed.data) : undefined;
          // Roam's inputDraft prepends the sender and any chat digest, then appends mention expansions.
          const extra = data?.mentions?.reduce((n, m) => n + m.blocks, 0) ?? 0;
          const text = words(data ? parts.slice(data.chat ? 2 : 1, parts.length - extra) : parts);
          if (!text) continue;
          const author = data?.author;
          if (
            parsed.kind === "pi.harness.input" &&
            author?.kind === "person" &&
            author.person === info.owner
          ) {
            await sink.entry({ ...source, kind: "typed", text });
          } else {
            await sink.entry({
              ...source,
              kind: "message",
              text: author ? (author.name || author.kind) + ": " + text : text,
            });
          }
        } else if (m.role === "assistant") {
          const text = words(parts);
          if (text) await sink.entry({ ...source, kind: "said", text });
          for (const p of parts)
            if (p.type === "toolCall" && p.id && p.name) {
              await sink.entry({
                ...source,
                kind: "run",
                id: call(p.id),
                running: true,
                name: p.name,
                input: p.arguments ?? {},
              });
            }
        } else if (m.role === "toolResult" && m.toolCallId) {
          await sink.result(call(m.toolCallId), {
            session,
            project: source.project,
            at,
            text: words(parts),
            failed: !!m.isError,
          });
        }
        titles.set(session, {
          value: title,
          at: Math.max(time, activity, titles.get(session)?.at ?? 0),
        });
      }
    }
    return titles;
  });
}

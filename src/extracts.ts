/** What followed a delivery, for later judgement. Only redaction uses models. */
import { byTime } from "./order.ts";
import { createHash } from "node:crypto";
import { isConnected, isOff } from "./connect.ts";
import { stopsAll } from "./failure.ts";
import { EXTRACT_LIMIT } from "./items.ts";
import { assistantRows, filesOf, type LogFolders } from "./logs.ts";
import type { MemoryRecord } from "./record.ts";
import type { EventOf, Usage } from "./usage.ts";

type Delivery = EventOf<"told" | "served" | "searched">;
function links(event: Delivery, messages: Set<string>) {
  if (event.kind === "searched")
    return { decisions: [], messages: event.hits.filter((id) => messages.has(id)) };
  if (event.kind === "served")
    return { decisions: [...event.decisions, ...event.others], messages: [] };
  const drawn = event.draws?.filter((one) => one.holdBack).map((one) => one.decision) ?? [];
  return { decisions: [...(event.decisions ?? []), ...drawn], messages: event.messages };
}

// Never serialize an input: even a shell command can contain a whole file.
function action(block: {
  type?: string;
  name?: unknown;
  text?: unknown;
  input?: Record<string, unknown>;
}) {
  if (block.type === "text" && typeof block.text === "string")
    return { text: block.text.trim(), limit: EXTRACT_LIMIT };
  if (block.type !== "tool_use" || typeof block.name !== "string") return undefined;
  const input = block.input && typeof block.input === "object" ? block.input : {};
  const purpose = [input.description, input.file_path, input.path, input.pattern, input.query].find(
    (value) => typeof value === "string" && value.trim(),
  );
  const program =
    typeof input.command === "string" &&
    /^\s*([a-zA-Z][a-zA-Z0-9._-]*)(?:\s|$)/.exec(input.command)?.[1];
  const summary = typeof purpose === "string" ? purpose : program || Object.keys(input).join(", ");
  const prefix = `Tool ${block.name}${summary ? " — " : ""}`;
  return { text: prefix + summary, limit: prefix.length + 160 };
}

const DAY = 24 * 60 * 60 * 1000;

interface Stretch {
  session: string;
  saidAt: string;
  until: string;
  decisions: string[];
  messages: string[];
  parts: { text: string; limit: number }[];
  length: number;
}

export async function saveExtracts(
  record: MemoryRecord,
  usage: Usage,
  folders: LogFolders,
  settings: string,
  allows: (session: string, at?: number) => boolean,
  stop: AbortSignal,
  since = "",
  now = Date.now(),
  beforeExtract?: () => Promise<void> | undefined,
) {
  if (await isOff(settings)) return;
  const { events } = await usage.events();
  const items = await record.items();
  const messageIds = new Set(
    items.filter((item) => item.kind === "message").map((item) => item.id),
  );
  const covered = Map.groupBy(
    items.filter((item) => item.kind === "extract"),
    (item) => item.session,
  );
  const deliveries = events.filter((one): one is Delivery => {
    if (one.kind !== "told" && one.kind !== "served" && one.kind !== "searched") return false;
    const { messages, decisions } = links(one, messageIds);
    return one.at >= since && messages.length + decisions.length > 0;
  });
  if (!deliveries.length) return;
  const bySession = Map.groupBy(deliveries, (one) => one.session);
  // A search can give both messages (searched) and decisions (served) in one call.
  const calls = Map.groupBy(
    deliveries.filter((one) => one.kind !== "told" && !one.session && one.call),
    (one) => (one.kind !== "told" ? one.call : undefined),
  );
  const sources = new Map(
    items.flatMap((one) => (one.kind === "decision" ? [[one.id, one.message] as const] : [])),
  );

  let failure: unknown;
  for (const path of await filesOf(folders)) {
    const pending = new Map<string, Delivery[]>();
    const current = new Map<string, Stretch>();
    const write = async (stretch: Stretch) => {
      const { session, saidAt } = stretch;
      if (covered.get(session)?.some((one) => one.saidAt <= stretch.until && saidAt <= one.until))
        return;
      const id = "extract-" + createHash("sha256").update(`${session} ${saidAt}`).digest("hex");
      const allowed = async () =>
        !stop.aborted &&
        allows(session) &&
        (await isConnected(settings, { session_id: session, transcript_path: path })) &&
        !(await isOff(settings));
      await beforeExtract?.();
      if ((await record.knows(id)) || !(await allowed())) return;
      const { parts, decisions, messages, until } = stretch;
      const text = await record.shortenExtract(parts);
      await record.add(
        { id, kind: "extract", session, saidAt, until, decisions, messages, text },
        undefined,
        allowed,
      );
    };
    // Report the first item error after giving every other stretch a chance.
    const save = (stretch: Stretch) =>
      write(stretch).catch((error: unknown) => {
        if (stopsAll(error)) throw error;
        failure ??= error;
      });
    for await (const { row, session, at } of assistantRows(path)) {
      if (stop.aborted) return;
      if (row.forkedFrom || row.message.model === "<synthetic>" || !allows(session, at.getTime()))
        continue;
      const timestamp = at.toISOString();
      if (timestamp < since || (!calls.size && !bySession.has(session))) continue;
      if (!pending.has(session))
        pending.set(session, [...(bySession.get(session) ?? [])].reverse());
      const queue = pending.get(session) as Delivery[];
      const parts: Stretch["parts"] = [];
      for (const block of row.message.content) {
        if (!block || typeof block !== "object") continue;
        const call = block.type === "tool_use" && calls.get(block.id);
        if (call) {
          queue.push(...call);
          queue.sort((a, b) => byTime(b, a));
        }
        const part = action(block);
        if (part?.text) parts.push(part);
      }
      if (!parts.length) continue;
      const next: Delivery[] = [];
      while (queue.length && (queue.at(-1)?.at ?? "") < timestamp) {
        const one = queue.pop();
        if (one && allows(session, Date.parse(one.at))) next.push(one);
      }
      let stretch = current.get(session);
      if (next.length) {
        if (stretch) await save(stretch);
        const given = next.map((event) => links(event, messageIds));
        const decisions = [...new Set(given.flatMap((one) => one.decisions))];
        const messages = [
          ...new Set([
            ...given.flatMap((one) => one.messages),
            ...decisions.flatMap((id) => sources.get(id) ?? []),
          ]),
        ];
        stretch = {
          session,
          saidAt: timestamp,
          until: timestamp,
          decisions,
          messages,
          parts: [],
          length: 0,
        };
        current.set(session, stretch);
      }
      if (!stretch || at.getTime() > Date.parse(stretch.saidAt) + DAY) continue;
      for (const part of parts) {
        if (stretch.length >= EXTRACT_LIMIT) break;
        stretch.length += (stretch.parts.length ? 1 : 0) + Math.min(part.text.length, part.limit);
        stretch.parts.push(part);
        stretch.until = timestamp;
      }
    }
    // EOF alone can mean the session is still answering.
    for (const stretch of current.values())
      if (stretch.length >= EXTRACT_LIMIT || now > Date.parse(stretch.saidAt) + DAY)
        await save(stretch);
  }
  if (failure) throw failure;
}

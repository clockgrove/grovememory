import { stat } from "node:fs/promises";
import { shortIds } from "./ids.ts";
import { assistantRows, type LogFolders, scanLogs } from "./logs.ts";
import { isDecision } from "./owner.ts";
import type { EventOf, NewEvent } from "./usage.ts";
import type { Item } from "./items.ts";
import { nameOf } from "./noticed.ts";

/** The ids in a text, whole or as the tools shorten them. A `-` or `_` at the end is no part of one. */
const ids = (text: string) =>
  [...text.matchAll(/(?<![\w-])[a-z0-9][a-z0-9_-]*(?:\.\.[a-z0-9_-]+)?/g)].map(([id]) => bare(id));
const bare = (id: string) => id.replace(/[-_]+$/, "");

/**
 * Where a session named, in its own words, what it had been given before: a decision, or a message
 * that the hook told. A tool's answer is found by the id its call has in the log too. What the hook
 * gave has none, so what the session wrote after that time counts.
 *
 * Only logs that changed at `since` or later are opened, and none that was last written before the first
 * answer. One that is opened is read from its start, as an answer can stand long before the words.
 */
export async function citedIn(
  folders: LogFolders,
  events: readonly EventOf<"served" | "told">[],
  items: readonly Item[],
  since = "",
): Promise<NewEvent[]> {
  return (await scanCitations(folders, events, items, since)).cited;
}

/** Only a complete scan can set the starting time for the next one. */
export async function scanCitations(
  folders: LogFolders,
  events: readonly EventOf<"served" | "told">[],
  items: readonly Item[],
  since = "",
) {
  const calls = new Map(
    events.flatMap((one) => (one.kind === "served" && one.call ? [[one.call, one]] : [])),
  );
  const told = Map.groupBy(
    events.filter((one) => one.kind === "told"),
    ({ session }) => session,
  );
  const cited: NewEvent[] = [];
  if (!calls.size && !told.size) return { cited, complete: false };
  const all = [...calls.values(), ...[...told.values()].flat()];
  const first = all.map(({ at }) => at).sort()[0] ?? "";
  const decisions = items.filter(isDecision);
  /** What an answer called each decision, as the record was then. */
  const namesIn = (at: string, given: readonly string[]) => {
    const short = shortIds(
      decisions.filter(({ receivedAt }) => receivedAt <= at).map(({ id }) => id),
    );
    return given.flatMap((id) => [[id, id] as const, [bare(short(id)), id] as const]);
  };
  const { files, complete } = await scanLogs(folders);
  for (const path of files) {
    const { mtime, ctime } = await stat(path);
    // A log that was moved here keeps the time it was written, and gets a new one of its change.
    if (mtime.toISOString() < first || ctime.toISOString() < since) continue;
    /** By each name a decision was given under in this log, which it is and by which call. */
    const names = new Map<string, { decision?: string; message?: string; call?: string }>();
    const heard = new Set<EventOf<"told">>();
    for await (const { row, session, at } of assistantRows(path)) {
      for (const one of told.get(session) ?? []) {
        if (heard.has(one) || one.at > at.toISOString()) continue;
        heard.add(one);
        for (const [name, decision] of namesIn(one.at, one.decisions ?? []))
          names.set(name, { decision });
        for (const message of one.messages)
          for (const name of [message, nameOf(message)]) names.set(name, { message });
      }
      for (const block of row.message.content) {
        const one = block.type === "tool_use" && calls.get(block.id);
        if (one)
          for (const [name, decision] of namesIn(one.at, [...one.decisions, ...one.others]))
            names.set(name, { decision, call: block.id });
        if (block.type !== "text" || !names.size) continue;
        for (const name of ids(String(block.text))) {
          const given = names.get(name);
          if (given) cited.push({ at: at.toISOString(), kind: "cited", session, ...given });
        }
      }
    }
  }
  return { cited, complete };
}

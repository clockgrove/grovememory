/** What searches need from the record, before the caller and history store are known. */
import { idsOf, type Item } from "./items.ts";
import { permissionScope } from "./owner.ts";
import { idOf, readingsOf, excludedReading, REWOUND, stemOf } from "./readings.ts";

export function pastInput(record: readonly Item[]) {
  const { items } = readingsOf(record);
  const scope = permissionScope(items);

  const read = new Set<string>();
  const sessions = new Set<string>();
  const decisions = new Set<string>();
  const hidden = new Set<string>();
  const withdrawn = new Set<string>();
  for (const item of items) {
    if (item.kind === "reading") {
      if (item.by === REWOUND) withdrawn.add(item.message);
      else read.add(item.message);
    }
    if (item.kind === "decision") {
      decisions.add(item.id);
      const grant = scope(item).permission;
      if (grant && (!grant.all || grant.sensitive || item.lasts === "once"))
        hidden.add(item.message);
    }
  }
  const markSources = new Set<string>();
  const reread = new Set<string>();
  for (const item of record) {
    if (item.kind === "message") sessions.add(item.session);
    // The active view drops withdrawn decisions. Their original readings
    // still control who can see the words, even during a concurrent write.
    if (item.kind === "reading" && item.by !== REWOUND && withdrawn.has(item.message)) {
      read.add(item.message);
      if (item.decisions.some((d) => d.permission)) hidden.add(item.message);
    }
    if (item.kind === "decision") {
      markSources.add(item.message);
      if (item.permission && withdrawn.has(item.message)) hidden.add(item.message);
    }
    if (item.kind === "addition") markSources.add(item.id);
    // Only these sources can lose a reading in readingsOf. Keep their whole
    // history since filtering agent decisions can change the winning match.
    if (item.kind === "reading" && (item.first || item.replaces || excludedReading(item)))
      reread.add(item.message);
  }

  // A reading is durable before its individual decisions are written.
  for (const item of items) {
    if (
      item.kind === "reading" &&
      item.decisions.some((d, i) => d.permission && !decisions.has(idOf(stemOf(item), i)))
    )
      hidden.add(item.message);
  }

  const sources = new Map(
    record
      .filter((item) => item.kind === "message")
      .filter((item) => hidden.has(item.id))
      .map(({ id, session, saidAt }) => [id, { session, saidAt }]),
  );
  return {
    read: [...read],
    sessions: [...sessions],
    copies: items.filter((item) => item.kind === "copy"),
    hidden: [...hidden].map((id) => ({ id, source: sources.get(id) })),
    markSources,
    get marks() {
      return markInputs(
        record.filter((item) => item.kind !== "reading" || reread.has(item.message)),
      );
    },
  };
}

// An isolated decision with no deadline cannot end or affect another decision.
// Keep both ends of links, including indirect ones through rereadings and evidence.
// Agent authorship, aliases and the clock are resolved by pastMarks at query time.
function markInputs(record: readonly Item[]): Item[] {
  if (!record.some((item) => item.kind === "decision")) return [];
  const needed = new Set<string>();
  for (const item of record) {
    if (item.kind === "message") continue;
    if (item.kind === "decision") {
      if (
        !item.does.length &&
        !item.was &&
        !item.follows &&
        !item.questions &&
        item.lasts !== "until"
      )
        continue;
      needed.add(item.id);
    }
    for (const id of idsOf(item)) needed.add(id);
  }
  for (const item of record)
    if (item.kind === "decision" && needed.has(item.id)) needed.add(item.message);

  const marks: Item[] = [];
  for (const item of record) {
    if (item.kind === "message") {
      if (!needed.has(item.id)) continue;
      // Evidence can use the time of a reply. Marks never quote the reply or the message.
      const { id, kind, saidAt, session, answering, answeringAt, receivedAt } = item;
      marks.push({
        id,
        kind,
        saidAt,
        session,
        receivedAt,
        text: "",
        answering: answering && " ",
        answeringAt,
      });
    } else if (item.kind === "decision") {
      if (needed.has(item.id)) marks.push(item);
    } else if (
      item.kind !== "note" &&
      item.kind !== "extract" &&
      item.kind !== "spending" &&
      item.kind !== "copy"
    )
      marks.push(item);
  }
  return marks;
}

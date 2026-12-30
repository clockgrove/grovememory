/** What each session was given, by the hook or by a tool, and what it could know by itself. */
import type { Decision, Item, Message } from "./items.ts";
import { readingsOf } from "./readings.ts";
import { linesOf, threadsOf } from "./threads.ts";
import type { Event } from "./usage.ts";
import { standings } from "./view.ts";

export interface Given {
  at: string;
  /** Unknown when the program that asked does not say. */
  session?: string;
  /** The hook, or the tool that gave it. */
  by: string;
  messages: string[];
  /** Those given as holding. */
  decisions: string[];
  characters: number;
}

export function givenIn(event: Event): Given[] {
  if (event.kind !== "told" && event.kind !== "served") return [];
  if (
    event.kind === "told" &&
    event.characters === 0 &&
    !event.messages.length &&
    !event.decisions?.length
  )
    return [];
  const { at, session, characters } = event;
  const to = { at, ...(session && { session }), characters };
  return event.kind === "told"
    ? [{ ...to, by: "hook", messages: event.messages, decisions: event.decisions ?? [] }]
    : [{ ...to, by: event.tool, messages: [], decisions: event.decisions }];
}

/** Looks up what sessions were given and what was said in them. */
export function givenTo(every: readonly Item[], events: readonly Event[]) {
  const { items, nowOf } = readingsOf(every);
  const all = events.flatMap(givenIn).map((one) => ({
    ...one,
    decisions: [...new Set(one.decisions.flatMap((id) => nowOf(id) ?? []))],
  }));
  const lineOf = linesOf(items);
  const messages = new Map(items.flatMap((one) => (one.kind === "message" ? [[one.id, one]] : [])));
  let standingById: ReturnType<typeof standings> | undefined;
  const readFrom = Map.groupBy(
    items.filter((item) => item.kind === "decision"),
    ({ message }) => message,
  );
  const message = (id: string | undefined): Message | undefined =>
    id === undefined ? undefined : messages.get(id);

  return {
    all,
    threads: threadsOf(items),
    lineOf,
    message,
    readFrom,
    /** Whether a message was typed in a session, or in the one that it is a copy of before that. */
    isSaidIn(session: string | undefined, id: string | undefined) {
      const said = message(id);
      return (
        said !== undefined &&
        (said.session === session ||
          (session !== undefined && said.saidAt <= (lineOf(session, "~").get(said.session) ?? "")))
      );
    },
    /** Whether the hook had told a session of a message by then. */
    isTold(session: string | undefined, id: string | undefined, by: string) {
      if (!session || !id) return false;
      const line = lineOf(session, by);
      return all.some(
        (one) =>
          one.session && one.at <= (line.get(one.session) ?? "") && one.messages.includes(id),
      );
    },
    /** Every decision in what was given, by itself or in the message it was read from. */
    decisionsIn: ({ decisions, messages }: Given) => [
      ...decisions.map((id) => ({ id, isQuote: false })),
      ...messages
        .flatMap((id): Decision[] => readFrom.get(id) ?? [])
        .filter((decision) => {
          standingById ??= standings(every);
          const { lasts } = standingById.get(decision.id)?.decision ?? decision;
          return lasts === "standing" || lasts === "until";
        })
        .map(({ id }) => ({ id, isQuote: true })),
    ],
  };
}

/** Index the earliest visible occurrence, retaining its source through copies. */
export function firstInLine(lineOf: ReturnType<typeof linesOf>) {
  const direct = new Map<string, Map<string, string>>();
  function include(session: string, id: string, at: string) {
    const starts = direct.get(session) ?? new Map<string, string>();
    const previous = starts.get(id);
    if (previous === undefined || at < previous) starts.set(id, at);
    direct.set(session, starts);
  }
  function visible(session: string) {
    const first = new Map<string, { session: string; at: string }>();
    for (const [source, through] of lineOf(session, "~"))
      for (const [id, at] of direct.get(source) ?? [])
        if (at <= through && at < (first.get(id)?.at ?? "~"))
          first.set(id, { session: source, at });
    return first;
  }
  function has(session: string, id: string) {
    for (const [source, through] of lineOf(session, "~")) {
      const at = direct.get(source)?.get(id);
      if (at !== undefined && at <= through) return true;
    }
    return false;
  }
  return { include, visible, has };
}

/** First delivery of each item to each named session, independent of the draw. */
export function firstDeliveries(
  { all, decisionsIn, lineOf }: ReturnType<typeof givenTo>,
  includeQuotes = false,
) {
  const index = firstInLine(lineOf);
  for (const given of all) {
    if (!given.session) continue;
    const decisions = includeQuotes ? decisionsIn(given).map(({ id }) => id) : given.decisions;
    for (const id of [...decisions, ...given.messages]) index.include(given.session, id, given.at);
  }
  const cache = new Map<string, ReturnType<typeof index.visible>>();
  return (session: string, id: string) => {
    const visible = cache.get(session) ?? index.visible(session);
    cache.set(session, visible);
    return visible.get(id);
  };
}

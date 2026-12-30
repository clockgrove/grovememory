/** What was said in each session, in its order, also when the session went on under another id. */
import { scriptMessages } from "./readings.ts";
import type { Item, Message } from "./items.ts";
import { inOrder } from "./order.ts";

/** By the id of each session a thread runs through, until when. */
type Line = ReadonlyMap<string, string>;

/** A withdrawn turn keeps only the session reply that preceded it. */
type Turn = Pick<Message, "id" | "saidAt" | "answering" | "answeringAt"> & { text?: string };

export interface Thread {
  session: string;
  /** Until when it runs through each session: itself, and those it is a copy of. */
  line: Line;
  /** What it alone reads: a message that several threads hold is read in one of them. */
  messages: Message[];
  next(message: Message): Turn | undefined;
  has(message: Message): boolean;
}

/** One side's words in a thread. What the session wrote is kept with the message that came next, and has its own time. */
export interface Entry {
  message: string;
  whose: "person" | "session";
  at: string;
  words: string;
}

export const entriesOf = (messages: readonly Turn[]): Entry[] =>
  messages.flatMap(({ id: message, saidAt: at, answering, answeringAt = at, text }) => [
    ...(answering
      ? [{ message, whose: "session" as const, at: answeringAt, words: answering }]
      : []),
    ...(text === undefined ? [] : [{ message, whose: "person" as const, at, words: text }]),
  ]);

/** Include ancestors even for a fork with no messages of its own. */
export function linesOf(items: readonly Item[]) {
  const copies = new Map(items.flatMap((one) => (one.kind === "copy" ? [[one.session, one]] : [])));
  return (session: string, until: string): Line => {
    const line = new Map([[session, until]]);
    for (let copy = copies.get(session); copy && !line.has(copy.of); copy = copies.get(copy.of)) {
      if (copy.until < until) until = copy.until;
      line.set(copy.of, until);
    }
    return line;
  };
}

/**
 * The threads the messages are in. A session that only went on in a copy is no thread of its own. One
 * that went on beside its copy is, and so is the copy: the two share what was said before.
 */
export function threadsOf(items: readonly Item[]): Thread[] {
  const scripts = scriptMessages(items);
  const messages = items.filter((item) => item.kind === "message").sort(inOrder);
  const lineOf = linesOf(items);
  const isIn = (line: Line, { session, saidAt }: Message) => saidAt <= (line.get(session) ?? "");
  const lines = new Map<string, Line>();
  const own = Map.groupBy(messages, ({ session }) => session);
  for (const [session, all] of own) {
    const line = lineOf(session, all.at(-1)?.saidAt ?? "");
    lines.set(session, line);
  }
  for (const [session, all] of own) {
    const last = all.at(-1);
    if (last && [...lines].some(([other, line]) => other !== session && isIn(line, last)))
      lines.delete(session);
  }
  const reads = Map.groupBy(messages, (message) =>
    lines.has(message.session)
      ? message.session
      : [...lines].find(([, line]) => isIn(line, message))?.[0],
  );
  return [...lines].flatMap(([session, line]) => {
    const turns = reads.get(session) ?? [];
    const messages = turns.filter(({ id }) => !scripts.has(id));
    if (!messages.length) return [];
    const following = new Map<string, Turn>();
    for (const [index, previous] of turns.entries()) {
      const next = turns[index + 1];
      if (!next || scripts.has(previous.id)) continue;
      const { id, saidAt, answering, answeringAt } = next;
      following.set(previous.id, scripts.has(id) ? { id, saidAt, answering, answeringAt } : next);
    }
    return [
      {
        session,
        line,
        messages,
        next: (message: Message) => following.get(message.id),
        has: (message: Message) => isIn(line, message),
      },
    ];
  });
}

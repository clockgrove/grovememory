/**
 * Reads what the person typed and writes down what it settles: one self-contained sentence for each
 * decision, how long it lasts, what it is about and what it does to earlier ones.
 *
 * A live message can be read before history catches up, then in order, and again with a reply.
 * Only the last of those readings counts. A model finds the messages that hold something and then writes
 * them, from the oldest on, so that each is read beside what held just before it. A model of another
 * family checks what would take an earlier decision away, and a third decides where the two differ.
 */
import {
  READERS,
  decide,
  find,
  firstOf,
  isFirst,
  overlaps,
  type NewDecision,
  type Part,
  stand,
  WORDING,
} from "./read-message.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { corrected } from "./corrections.ts";
import { agreed, askEach, CHECKERS, type Checkers, judgeOf, settle } from "./doubt.ts";
import { kindOf, Progress, stopsAll } from "./failure.ts";
import {
  type Answers,
  type Decision,
  HOW,
  type Item,
  LASTS,
  type Message,
  type Reading,
} from "./items.ts";
import { idOf, isLive, isWhole, liveOf, readingsOf, REWOUND, stemOf } from "./readings.ts";
import type { Models } from "./models.ts";
import type { MemoryRecord } from "./record.ts";
import type { MemorySearch } from "./search.ts";
import { type Entry, entriesOf, type Thread, threadsOf } from "./threads.ts";
import { inOrder } from "./order.ts";
import { lineFrom, standings } from "./view.ts";
import { forEach, inParts } from "./workers.ts";

/** How many messages of a thread are read together at most. */
const TOGETHER = 8;
/** How many earlier decisions the writer is shown for each of them. */
const NEAREST = 5;
/** Messages looked at at once. They only wait on the service. */
const FIND_AT_ONCE = 64;
/** Parts written at once, of sessions that went on side by side. */
const WRITE_AT_ONCE = 8;

/** The names each project had before, by its name now, as the hosts of the repositories told. */
export function formerNames(messages: readonly Message[]): Map<string, string[]> {
  const formerly = new Map<string, string[]>();
  for (const { renamed = [] } of messages)
    for (const { was, now } of renamed)
      if (!formerly.get(now)?.includes(was)) formerly.set(now, [...(formerly.get(now) ?? []), was]);
  return formerly;
}

/**
 * The projects that a session's folder is in, or that it worked in most near some message. One that
 * was never more than looked at, such as somebody else's repository, is not among them.
 */
const mainProjects = (messages: readonly Message[]) =>
  new Set(messages.flatMap(({ project, worked = [] }) => [project ?? [], worked[0] ?? []].flat()));

/**
 * The messages of each thread that are to be read, in their order: those that were not yet, and those
 * whose first reading was before the session's reply was known. The person's next message has the reply.
 */
export function dueToRead(items: readonly Item[]) {
  const readings = items.filter((item) => item.kind === "reading");
  const read = new Set(readings.filter((one) => !isLive(one)).map(({ message }) => message));
  const whole = new Set(readings.filter(isWhole).map(({ message }) => message));
  const threads = threadsOf(items).map((thread) => ({
    thread,
    due: thread.messages.filter(
      (message) => !read.has(message.id) || (thread.next(message) && !whole.has(message.id)),
    ),
  }));
  // A rewind cancels decisions, but search still needs a permission check.
  // Read each withdrawn turn alone so it cannot supply context to its replacement.
  const withdrawn = new Set(readings.filter((one) => one.by === REWOUND).map((one) => one.message));
  if (withdrawn.size) {
    for (const one of readings) if (one.by !== REWOUND) withdrawn.delete(one.message);
    for (const item of items) {
      if (item.kind !== "message" || !withdrawn.has(item.id)) continue;
      for (const thread of threadsOf([item])) threads.push({ thread, due: [item] });
    }
  }
  return threads;
}

/** The messages that nothing has read yet. */
export function unread(items: readonly Item[]): Message[] {
  const read = new Set(
    items.flatMap((one) => (one.kind === "reading" && one.by !== REWOUND ? [one.message] : [])),
  );
  return items.filter((item) => item.kind === "message").filter(({ id }) => !read.has(id));
}

/**
 * The messages that are due to be read again, because the person said that something read from them is
 * wrong: each with that correction, what is wrong, what stays, and the id the reading gets. The id
 * comes from the message and the correction, so two runs make one reading.
 */
export function dueAgain(all: readonly Item[]) {
  const { items } = readingsOf(all);
  const { was } = corrected(items);
  const standing = standings(items);
  const ids = new Set(all.map(({ id }) => id));
  const messages = new Map(items.flatMap((one) => (one.kind === "message" ? [[one.id, one]] : [])));
  const read = Map.groupBy(
    items.filter((item) => item.kind === "decision"),
    ({ message }) => message,
  );
  return [...read].flatMap(([id, decisions]) => {
    const message = messages.get(id);
    const isWrong = (one: Decision) => was(one.id)?.says === "wrong";
    const wrong = decisions.filter(isWrong).map(({ text }) => text);
    const kept = decisions.flatMap(({ id }) => standing.get(id)?.decision.text ?? []);
    const after = new Set(decisions.filter(isWrong).flatMap((one) => was(one.id)?.id ?? []));
    return [...after].flatMap((correction) => {
      const hash = createHash("sha256").update(`${id} ${correction}`).digest("hex");
      const reading = `reading-${hash.slice(0, 32)}`;
      const again = { wrong, kept, reading };
      return message && !ids.has(reading) ? [{ message, after: correction, again }] : [];
    });
  });
}

export interface Options {
  readers?: typeof READERS;
  progress?: Progress;
  /** Only these already-read messages, in place of all automatic work. */
  selected?: readonly string[];
  /** The feeder yields between small batches. New arrivals go first while history is missing. */
  feeder?: { savingHistory: boolean };
}

/**
 * Reads every message that is due. It goes on past what fails, unless everything else would fail too.
 * Running it again, or twice at once, adds nothing twice.
 */
export async function writeDecisions(
  record: MemoryRecord,
  search: MemorySearch,
  models: Models,
  { readers = READERS, progress = new Progress(), feeder, selected }: Options = {},
): Promise<void> {
  try {
    let items = await record.items();
    if (selected) {
      await read(items, record, search, models, { readers, progress, selected });
      return;
    }
    const run = (live?: ReadonlySet<string>) =>
      read(items, record, search, models, { readers, progress, feeder }, live);
    // The message keeps its priority through retries and restarts. Any saved
    // reading, including a provisional one, completes that first turn.
    const fresh = feeder ? unread(items).filter((one) => one.live) : [];
    if (feeder && fresh.length) {
      const arrivals = new Set(fresh.map(({ id }) => id));
      const settled = new Set(
        items.flatMap((one) => (one.kind === "reading" && !isLive(one) ? [one.message] : [])),
      );
      const backlog = items.some(
        (one) => one.kind === "message" && !arrivals.has(one.id) && !settled.has(one.id),
      );
      if (feeder.savingHistory || backlog) {
        await run(arrivals);
        if (feeder.savingHistory || progress.ending?.aborted) return;
        items = await record.items();
      }
    }
    if (!feeder?.savingHistory && !progress.ending?.aborted) await run();
  } finally {
    await record.finishChanges();
  }
}

async function read(
  items: readonly Item[],
  record: MemoryRecord,
  search: MemorySearch,
  models: Models,
  {
    readers,
    progress,
    feeder,
    selected,
  }: Options & { readers: typeof READERS; progress: Progress },
  live?: ReadonlySet<string>,
) {
  const messages = items.filter((item) => item.kind === "message");
  const [projects, formerly] = [mainProjects(messages), formerNames(messages)];

  const holding = new Map<string, string>();
  const keep = async (
    message: Message,
    decisions: NewDecision[],
    reader: string,
    {
      id = `${message.id}-r`,
      after,
      first,
      replaces,
    }: Partial<Pick<Reading, "id" | "after" | "first" | "replaces">> = {},
  ) => {
    const by = `${reader} ${WORDING}`;
    const from = {
      message: message.id,
      ...(after && { after }),
      ...(first && { first }),
      ...(replaces && { replaces }),
    };
    const text = id === liveOf(message.id) ? (holding.get(message.id) ?? "") : "";
    const reading = { id, kind: "reading", ...from, decisions, by, text } as const;
    const added = await record.add({ ...reading, saidAt: new Date().toISOString() });
    if (added) progress.did++;
    // Another run can have read it in the meantime. Its answer counts then.
    const kept = added ?? (await record.get(id));
    if (kept?.kind === "reading") await addDecisions(record, message, kept);
    return added !== undefined;
  };
  /** Whether it was done. */
  const tried = async (some: { id: string }[], work: () => Promise<void>) => {
    try {
      await work();
      return true;
    } catch (error) {
      if (stopsAll(error)) throw error;
      const kind = kindOf(error);
      // A refused batch says nothing about which messages will be refused on their own.
      if (some.length > 1 && kind === "RequestRefused") return false;
      for (const { id } of some) progress.fail(id, kind);
      return false;
    }
  };

  // A run that stopped between a reading and its decisions is finished first.
  const ids = new Set(items.map(({ id }) => id));
  const byId = new Map(messages.map((message) => [message.id, message]));
  for (const item of items)
    if (
      item.kind === "reading" &&
      (!selected || selected.includes(item.message)) &&
      item.decisions.some((_, n) => !ids.has(idOf(stemOf(item), n)))
    ) {
      const message = byId.get(item.message);
      if (message) await addDecisions(record, message, item);
    }

  const firstReadings = new Map(
    readingsOf(items).items.flatMap((item) =>
      item.kind === "reading" && item.first ? [[item.message, item] as const] : [],
    ),
  );
  const threads = dueToRead(items).map(({ thread, due }) => ({
    thread,
    due: due.filter(({ id }) => (!live || live.has(id)) && progress.may(id)),
  }));
  /** Those whose reply is not known yet. */
  const early = new Set(
    threads.flatMap(({ thread }) => {
      const last = thread.messages.at(-1);
      return last && !thread.next(last) ? [last.id] : [];
    }),
  );
  const readingOf = ({ id }: Message) =>
    live && holding.has(id)
      ? { id: liveOf(id), first: true as const }
      : early.has(id)
        ? { id: firstOf(id), first: true as const }
        : {};
  type Due = { thread: Thread; message: Message; next: ReturnType<Thread["next"]> };
  /** Finds what the messages hold. What fails is tried again before anything later is written. */
  const findIn = async (some: Due[]): Promise<void> => {
    const failed: Due[] = [];
    const findOne = async (one: Due) => {
      const { message, next } = one;
      const isDone = await tried([message], async () => {
        const prior = firstReadings.get(message.id);
        if (prior && isLive(prior) && !next) {
          holding.set(message.id, prior.text);
          return;
        }
        const { holds, about } = await find(models, message, next, readers.finder);
        if (holds) holding.set(message.id, about);
        else await keep(message, [], readers.finder, readingOf(message));
      });
      if (!isDone && progress.may(message.id)) failed.push(one);
    };
    await forEach(some, FIND_AT_ONCE, findOne, progress.ending);
    if (failed.length && !progress.ending?.aborted) await findIn(failed);
  };

  const partOf = (thread: Thread, some: Message[]): Part => {
    const [first, last] = [some[0], some.at(-1)] as [Message, Message];
    const around = thread.messages.filter(
      ({ saidAt }) => saidAt >= first.saidAt && saidAt <= last.saidAt,
    );
    const context = around.flatMap((message) => {
      const next = thread.next(message);
      return next && (message.id === last.id || next.text === undefined)
        ? [message, next]
        : [message];
    });
    return {
      messages: some.map((message) => ({ message, about: holding.get(message.id) ?? "" })),
      thread: entriesOf(context),
      day: entriesOf(
        thread.messages.filter(
          ({ saidAt }) =>
            saidAt < first.saidAt && saidAt.slice(0, 10) === first.saidAt.slice(0, 10),
        ),
      ),
      ...{ projects, formerly, early, live: !!live },
      async earlier(about) {
        const items = await record.items();
        const isMine = ({ message }: Decision) => some.some(({ id }) => id === message);
        // What the first reading of one found would hide what that did something to.
        const others = items.filter(
          (item) => item.kind !== "decision" || !isMine(item) || (!selected && !isFirst(item)),
        );
        const all = standings(others, { at: first.saidAt });
        const open = new Map(
          [...all].filter(
            ([, { state, decision }]) =>
              ["holds", "stale", "unsure", "leaning"].includes(state) && !isMine(decision),
          ),
        );
        if (!open.size) return [];
        const near = new Map<string, Decision>();
        for (const words of about) {
          const options = { limit: NEAREST, keep: (id: string) => open.has(id) };
          for (const { item } of await search.search(items, words, options)) {
            const found = open.get(item.id)?.decision;
            if (found) near.set(found.id, found);
          }
        }
        // The condition and its consequence can be about quite different things.
        for (const { decision, state } of open.values()) {
          if (!decision.rule || state !== "holds") continue;
          const { target } = decision.rule;
          const current = target && lineFrom(all, target).at(-1)?.decision;
          if (current && open.has(current.id)) {
            near.set(current.id, current);
            near.set(decision.id, { ...decision, rule: { ...decision.rule, target: current.id } });
          } else {
            near.set(decision.id, decision);
          }
          // A choice can postdate the rule, or be a second consequence with
          // no link of its own. Rank only choices the writer hasn't seen yet.
          const keep = (id: string) => {
            const choice = open.get(id)?.decision;
            return (
              !!choice &&
              !choice.rule &&
              !near.has(id) &&
              overlaps(decision.applies, choice.applies)
            );
          };
          for (const { item } of await search.search(items, decision.text, {
            limit: NEAREST,
            keep,
          })) {
            const found = open.get(item.id)?.decision;
            if (found) near.set(found.id, found);
          }
        }
        return [...near.values()].sort(inOrder);
      },
    };
  };
  if (selected) {
    const { items: current } = readingsOf(await record.items());
    const readings = Map.groupBy(
      current.filter((one) => one.kind === "reading"),
      (one) => one.message,
    );
    const old = new Map(
      current.filter((one) => one.kind === "decision").map((one) => [one.id, one]),
    );
    const { isMoot } = corrected(current);
    const targets = new Map<string, string>();
    for (const key of selected) {
      const message = byId.get(key);
      const thread = threads.find(({ thread }) =>
        thread.messages.some((one) => one.id === key),
      )?.thread;
      const before = readings.get(key) ?? [];
      const main = before.find((one) => !one.after);
      if (!message || !thread || !main) throw new Error("Expected an already-read message.");
      // Concurrent runs replacing the same reading share an id. The next request gets a new one.
      const prior = main.replaces ? main.id : "";
      const hash = createHash("sha256").update(`manual ${key} ${prior}`).digest("hex");
      const id = `reading-${hash.slice(0, 32)}`;
      holding.set(key, message.text);
      const part = { ...partOf(thread, [message]), reading: id };
      const written = (await decide(models, part, readers)).get(key) ?? [];
      for (const reading of before)
        if (!isMoot(reading)) await stand(models, readers.checker, reading, written);
      // A link can point within this message or to one already replaced in this run.
      for (const [n, one] of written.entries())
        for (const was of one.was ?? []) targets.set(was, idOf(id, n));
      // The writer may not have seen an old link's target among its nearest decisions.
      for (const one of written) {
        for (const was of one.was ?? []) {
          for (const link of old.get(was)?.does ?? []) {
            const to = targets.get(link.to) ?? link.to;
            const at = one.does.findIndex((other) => other.to === to);
            if (at < 0) one.does.push({ ...link, to });
            else if (
              one.does[at]?.how === link.how ||
              (link.checked.length && agreed(link.checked) === "yes")
            )
              one.does[at] = { ...link, to };
          }
        }
      }
      const replaces = before.map((one) => one.id);
      if (!(await keep(message, written, readers.writer, { id, replaces }))) {
        // A concurrent reader may have kept a different order or different matches.
        const { nowOf } = readingsOf(await record.items());
        targets.clear();
        for (const was of old.keys()) {
          const now = nowOf(was);
          if (now && now !== was) targets.set(was, now);
        }
      }
    }
    return;
  }

  const writeFound = async (batch: Due[]) => {
    const found = batch.filter(({ message }) => holding.has(message.id));
    const parts = [...Map.groupBy(found, ({ thread }) => thread)].flatMap(([thread, due]) => {
      const dueMessages = due.map(({ message }) => message);
      const days = Map.groupBy(dueMessages, dayOf);
      return [...days.values()]
        .flatMap((day) => inParts(day, TOGETHER))
        .map((some) => ({ thread, some, from: some[0]?.saidAt ?? "" }));
    });
    parts.sort((a, b) => (a.from < b.from ? -1 : 1));

    // A part waits for all that was settled before its first message. Sessions side by side do not.
    const done: { until: string; work: Promise<void> }[] = [];
    await forEach(parts, WRITE_AT_ONCE, async ({ thread, some, from }) => {
      const before = done.filter(({ until }) => until < from).map(({ work }) => work);
      const write = (some: Message[]) =>
        tried(some, async () => {
          const written = await decide(models, partOf(thread, some), readers);
          // The rest was written beside this run's own reading. When another run's was kept, it is
          // left for the next run.
          for (const message of some) {
            const [before, now] = [firstReadings.get(message.id), written.get(message.id) ?? []];
            if (before) await stand(models, readers.checker, before, now);
            if (!(await keep(message, now, readers.writer, readingOf(message)))) return;
          }
        });
      const work = Promise.allSettled(before).then(async () => {
        if (await write(some)) return;
        // What failed together is tried again one by one, before anything later is written.
        for (const message of some) while (progress.may(message.id) && !(await write([message])));
      });
      done.push({ until: some.at(-1)?.saidAt ?? "", work });
      await work;
    });
  };

  // Before anything later is written, which may be about it. One message is read once at a time.
  while (!live) {
    const due = dueAgain(await record.items()).filter(
      ({ again }) => !record.skipped(again.reading) && progress.may(again.reading),
    );
    const next = [...Map.groupBy(due, ({ message }) => message.id).values()].flatMap(
      ([one]) => one ?? [],
    );
    if (!next.length || progress.ending?.aborted) break;
    const readAgain = async ({ message, after, again }: (typeof next)[number]) => {
      await tried([{ id: again.reading }], async () => {
        const isIn = ({ thread }: { thread: Thread }) =>
          thread.messages.some(({ id }) => id === message.id);
        const thread = threads.find(isIn)?.thread;
        if (!thread) throw new Error("The message is in no session.");
        const about = again.wrong.join("\n");
        const part = { ...partOf(thread, [message]), messages: [{ message, about }], again };
        const written = (await decide(models, part, readers)).get(message.id) ?? [];
        await keep(message, written, readers.writer, { id: again.reading, after });
      });
    };
    await forEach(next, WRITE_AT_ONCE, readAgain, progress.ending);
  }

  const all = threads
    .flatMap(({ thread, due }) =>
      due.map((message): Due => ({ thread, message, next: thread.next(message) })),
    )
    .sort((a, b) => inOrder(a.message, b.message));
  // Always write what was found before yielding. The feeder checks for new arrivals
  // every writer-sized batch, while a one-off import can find whole days together.
  const batches = feeder
    ? inParts(all, TOGETHER)
    : Map.groupBy(all, ({ message }) => dayOf(message)).values();
  let some: Due[] = [];
  for (const batch of batches) {
    some.push(...batch);
    if (!feeder && some.length < FIND_AT_ONCE && batch.at(-1) !== all.at(-1)) continue;
    if (progress.ending?.aborted) return;
    await findIn(some);
    await writeFound(some);
    holding.clear();
    some = [];
  }
}

const dayOf = ({ saidAt }: Message) => saidAt.slice(0, 10);

async function addDecisions(record: MemoryRecord, message: Message, reading: Reading) {
  const { after, decisions } = reading;
  for (const [n, { sentence, ...rest }] of decisions.entries()) {
    const said = { saidAt: message.saidAt, message: message.id, text: sentence };
    const id = idOf(stemOf(reading), n);
    await record.add({ id, kind: "decision", ...said, ...(after && { after }), ...rest });
  }
}

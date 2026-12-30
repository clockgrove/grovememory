/**
 * Counts in the past of some sessions what there is to compare the memory with: how often the person
 * had to say a decision again, and how often they corrected a session that went against an earlier one.
 *
 * `node src/before.ts [--session <id>]... [--from <day>] [--to <day>] [--sample <n>] [--go-on]
 * [--max-usd <dollars>] [--without-terminal] <folder of logs>...`, with the settings of `src/dream.ts`
 * and GROVEMEMORY_USAGE_DIR.
 *
 * It takes the sessions that are connected, unless some are named, and of each what was typed before the
 * memory gave it anything. It reads the oldest days first, as a sample, says what the rest would cost by
 * what that was charged, and stops. `--go-on` reads the rest. Then it prints the numbers and writes them
 * to `daily/before.json`, for the page. What was read is in the record, so nothing is paid for twice.
 */
import { justBefore, inOrder } from "./order.ts";
import { parseArgs } from "node:util";
import { JUDGES, judge, type JudgingBatch } from "./past-judge.ts";
import { connected, switches } from "./connect.ts";
import { judgedIn } from "./daily.ts";
import { dayIn, timeZoneOf } from "./days.ts";
import { dueToRead } from "./decide.ts";
import {
  above0,
  type Dream,
  dream,
  type Estimate,
  estimate,
  noteSteps,
  type Settings,
  type Step,
  stepsOf,
  withoutErased,
} from "./dream.ts";
import { repositoriesOf } from "./events.ts";
import { kindOf, type Progress, stopsAll } from "./failure.ts";
import { askGitHub, askOnce, type Repository } from "./github.ts";
import { givenIn, givenTo } from "./given.ts";
import type { Item, Message } from "./items.ts";
import { notMine } from "./not-mine.ts";
import { messagesIn, type NewMessage } from "./logs.ts";
import { saveCopies } from "./save-logs.ts";
import { Meter } from "./meter.ts";
import { type Models, openModels } from "./models.ts";
import { repeatsIn, stoodAt } from "./noticed.ts";
import { openProjects, openRecord, openRedactor } from "./open.ts";
import { openUsage } from "./open-usage.ts";
import { BEFORE } from "./page-store.ts";
import { type MemorySearch, openSearch } from "./search.ts";
import { entriesOf, threadsOf } from "./threads.ts";
import type { Event, Usage } from "./usage.ts";
import { isAbout, isListed } from "./view.ts";
import { forEach } from "./workers.ts";

/** How many messages make a sample, with the rest of the last one's day. */
const SAMPLE = 100;
/** Days of sessions judged at once. They only wait on the services. */
const AT_ONCE = 8;
/**
 * How many earlier decisions the judges are shown for a message: those nearest to its words, and those
 * nearest to what it answers. All that held would be more with each day, and the sample's price too low.
 */
const NEAREST = 5;
/** How much of what a message answers is looked for: its end. */
const ANSWERED = 1000;

/** Numbers alone. `saidThere`: how many of them the person had said in that very session. */
export interface Before {
  v: 1;
  madeAt: string;
  timeZone: string;
  /** The days of the first and the last message. */
  from: string;
  to: string;
  sessions: number;
  /** How many messages the person typed there. Both numbers are out of these. */
  typed: number;
  /** A decision that the person said again while it held. */
  repeated: { count: number; saidThere: number };
  /**
   * A message that corrected its session for going against an earlier decision. The memory had told
   * nothing, so it is not what `ignored` counts. Judged as that is.
   */
  against: { count: number; saidThere: number; unsure: number; differed: number };
}

type Said = Pick<Message, "id" | "session" | "saidAt" | "answering">;
export interface Chosen {
  sessions: readonly string[];
  /** Days of `timeZone`. */
  from?: string | undefined;
  to?: string | undefined;
  timeZone: string;
  /** Only what is of a UTC day before this one's, so that each can be judged whole. */
  now: string;
}

/** Whether a message is of those sessions and days, and from before the memory gave the session anything. */
export function isPast(
  items: readonly Item[],
  events: readonly Event[],
  { sessions, from = "", to = "~", timeZone, now }: Chosen,
): (message: Pick<Said, "session" | "saidAt">) => boolean {
  const copies = new Map(items.flatMap((one) => (one.kind === "copy" ? [[one.session, one]] : [])));
  const given = events.flatMap(givenIn); // by their time, as the events are
  const lines = sessions.map((session) => {
    /** By each session it runs through, until when. */
    const line = new Map([[session, now.slice(0, 10)]]);
    for (let copy = copies.get(session); copy && !line.has(copy.of); copy = copies.get(copy.of))
      line.set(copy.of, copy.until);
    const told = given.filter(({ at, session = "" }) => at <= (line.get(session) ?? ""));
    return { line, first: told[0]?.at ?? "~" };
  });
  return ({ session, saidAt }) => {
    const day = dayIn(timeZone, saidAt);
    return (
      day >= from &&
      day <= to &&
      saidAt < now.slice(0, 10) &&
      lines.some(({ line, first }) => saidAt < first && saidAt <= (line.get(session) ?? ""))
    );
  };
}

/** The part of a day that is to be judged. */
export interface Due {
  id: string;
  day: Message[];
  judged: Message[];
}

/** What answered a session and was not judged, of these messages, by the session's day. */
export function dueIn(
  items: readonly Item[],
  events: readonly Event[],
  ids: ReadonlySet<string>,
): Due[] {
  const done = new Set(events.flatMap((one) => (one.kind === "against" ? [one.message] : [])));
  return threadsOf(items).flatMap(({ session, messages }) =>
    [...Map.groupBy(messages, ({ saidAt }) => saidAt.slice(0, 10))].flatMap(([date, day]) => {
      const judged = day.filter(({ id, answering }) => answering && ids.has(id) && !done.has(id));
      return judged.length ? [{ id: `against ${session} ${date}`, day, judged }] : [];
    }),
  );
}

/** One day with, for each message, the earlier decisions nearest to it that held when it was typed. */
export async function batchFor(
  { id, day, judged }: Due,
  items: readonly Item[],
  search: MemorySearch,
) {
  const batch: JudgingBatch = {
    kind: "against",
    id,
    entries: entriesOf(day),
    asked: [],
    judged: [],
  };
  for (const message of judged) {
    const { saidAt, answering = "", answeringAt: before = saidAt, project, worked = [] } = message;
    const just = justBefore(saidAt);
    const held = new Map(
      [...stoodAt(items, just)].filter(
        ([, one]) =>
          isListed(one) &&
          one.decision.saidAt < before &&
          [project, ...worked].some((name) => isAbout(one.decision.applies, name)),
      ),
    );
    const may = new Set<number>();
    const options = { limit: NEAREST, keep: (id: string) => held.has(id) };
    if (held.size)
      for (const words of [message.text, answering.slice(-ANSWERED).toWellFormed()])
        for (const { item } of await search.search(items, words, options)) {
          const of = held.get(item.id)?.decision;
          if (!of) continue;
          let n = batch.asked.findIndex((other) => other.of.id === of.id);
          if (n < 0) n = batch.asked.push({ at: of.saidAt, of, session: message.session }) - 1;
          may.add(n);
        }
    batch.judged.push({ message, may });
  }
  return batch;
}

/** Has judged which of these messages corrected their session for going against an earlier decision. */
export async function judgeBefore(
  usage: Usage,
  items: readonly Item[],
  { models, search }: Pick<Settings, "models" | "search">,
  ids: ReadonlySet<string>,
  progress: Progress,
): Promise<void> {
  const due = dueIn(items, (await usage.events()).events, ids);
  await forEach(
    due.filter(({ id }) => progress.may(id)),
    AT_ONCE,
    async (one) => {
      try {
        const batch = await batchFor(one, items, search);
        const [some, none] = [true, false].map((is) =>
          batch.judged.filter(({ may }) => may.size > 0 === is),
        ) as [JudgingBatch["judged"], JudgingBatch["judged"]];
        if (some.length) await usage.add(...(await judge(models, { ...batch, judged: some })));
        await usage.add(
          ...none.map(({ message: { id: message, session } }) => ({
            ...{ kind: "against" as const, session, message, answers: [], result: "no" as const },
          })),
        );
        progress.did += batch.judged.length;
      } catch (error) {
        if (stopsAll(error)) throw error;
        progress.fail(one.id, kindOf(error));
      }
    },
    progress.ending,
  );
}

/** Counts, when all of these messages were read and judged. */
export function countBefore(
  items: readonly Item[],
  events: readonly Event[],
  ids: ReadonlySet<string>,
  timeZone: string,
): Before {
  const typed = items.filter((one) => one.kind === "message" && ids.has(one.id)) as Message[];
  const times = typed.map(({ saidAt }) => saidAt).sort();
  const decisions = new Map(
    items.flatMap((one) => (one.kind === "decision" ? [[one.id, one.message]] : [])),
  );
  const { isSaidIn } = givenTo(items, []);
  const there = (cases: { session: string; decision?: string }[]) =>
    cases.filter(({ session, decision = "" }) => isSaidIn(session, decisions.get(decision))).length;
  const repeated = repeatsIn(items).filter(({ message }) => ids.has(message));
  const { cases, unsure, differed } = judgedIn(
    events.filter((one) => one.kind === "against").filter(({ message }) => ids.has(message)),
  );
  return {
    ...{ v: 1, madeAt: new Date().toISOString(), timeZone },
    ...{ from: dayIn(timeZone, times[0]), to: dayIn(timeZone, times.at(-1)) },
    ...{ sessions: new Set(typed.map(({ session }) => session)).size, typed: typed.length },
    repeated: { count: repeated.length, saidThere: there(repeated) },
    against: {
      ...{ count: cases.length, saidThere: there(cases) },
      ...{ unsure: unsure.length, differed },
    },
  };
}

export interface Outcome {
  /** What the rest would cost. Absent when nothing is left to read. */
  price?: Estimate;
  /** What was read just now. */
  did?: Dream;
  /** The numbers, once nothing is left to read. */
  before?: Before;
}

/**
 * Reads the sample when that was not done, and with `goOn` the rest. `settings.messages` is all that
 * the logs hold.
 */
export async function readBefore(
  { usage, ...settings }: Settings & { usage: Usage },
  chosen: Chosen,
  {
    sample = SAMPLE,
    goOn = false,
    meter = new Meter(),
    tell,
  }: { sample?: number; goOn?: boolean; meter?: Meter; tell?: (line: string) => void } = {},
): Promise<Outcome> {
  const { record, models, search } = settings;
  await record.finishErasing();
  const messages = await withoutErased(record, settings.messages);
  const read = async () => ({
    items: await record.items(),
    events: (await usage.events()).events,
  });
  const first = await read();
  const past = isPast(first.items, first.events, chosen);
  const saved = first.items.filter((item) => item.kind === "message");
  const all = [...new Map([...messages, ...saved].map((one) => [one.id, one])).values()]
    .filter(past)
    .sort(inOrder);
  if (!all.length) throw new Error("Nothing was typed in those sessions on those days.");
  const some: Said[] = [];
  for (const day of Map.groupBy(all, ({ saidAt }) => saidAt.slice(0, 10)).values())
    if (some.length < sample) some.push(...day);

  /** What waits of these messages, with what else in the record would be read with them. */
  const waiting = async (part: readonly Said[]) => {
    const { items, events } = await read();
    const [ids, there] = [part, items].map((list) => new Set(list.map(({ id }) => id))) as [
      Set<string>,
      Set<string>,
    ];
    const unread = dueToRead(items).flatMap(({ due }) => due);
    const judging = dueIn(items, events, ids).flatMap(({ judged }) => judged).length;
    const unsaved = part.filter(({ id }) => !there.has(id));
    return {
      ...{ items, events, ids },
      others: unread.filter(({ id }) => !ids.has(id)).length,
      toJudge: judging + unsaved.filter(({ answering }) => answering).length,
      isDone: !unsaved.length && !judging && !unread.some(({ id }) => ids.has(id)),
    };
  };
  const stepsFor = ({ ids, toJudge }: Awaited<ReturnType<typeof waiting>>): Step[] => {
    let left: number | undefined = toJudge;
    return [
      ...stepsOf({
        ...settings,
        now: chosen.now,
        messages: messages.filter(({ id }) => ids.has(id)),
      }),
      {
        ...{ name: "corrections", of: "messages", models: Object.values(JUDGES) },
        waiting: () => left,
        async run(progress) {
          const items = await record.items();
          await judgeBefore(usage, items, { models, search }, ids, progress);
          left = dueIn(items, (await usage.events()).events, ids).flatMap(
            ({ judged }) => judged,
          ).length;
        },
      },
    ];
  };
  const run = async (part: Awaited<ReturnType<typeof waiting>>) => {
    if (part.others)
      throw new Error(
        `${part.others} other messages in this record still wait to be read, and would be paid for too. Let grovememory feed or grovememory dream read them first, or name another folder in GROVEMEMORY_DIR.`,
      );
    const did = await dream(stepsFor(part), record, meter, tell);
    await noteSteps(usage, did);
    return did;
  };

  const outcome: Outcome = {};
  let [whole, sampled] = [await waiting(all), await waiting(some)];
  if (!whole.isDone) {
    if (!sampled.isDone) {
      if (goOn) throw new Error("What it costs is not known yet. Run it without --go-on first.");
      outcome.did = await run(sampled);
    } else if (goOn) outcome.did = await run(whole);
    whole = await waiting(all);
  }
  if (!whole.isDone) return { ...outcome, price: estimate(stepsFor(whole), whole.items) };
  const before = countBefore(whole.items, whole.events, whole.ids, chosen.timeZone);
  await usage.storage.replace(BEFORE, `${JSON.stringify(before, null, 2)}\n`);
  return { ...outcome, before };
}

const dollars = (usd: number) => (usd ? `$${usd.toFixed(usd < 0.1 ? 4 : 2)}` : "$0");

/** What waits for each step, and what it would cost. */
export function priceText({ steps, usd }: Estimate): string {
  const known = steps.reduce((sum, one) => sum + (one.usd ?? 0), 0);
  return [
    "Still to read:",
    ...steps.map(
      ({ step, waiting, of, usd }) =>
        `  ${step}: ${waiting ?? "?"} ${of}, ${usd === null ? "price not known" : dollars(usd)}`,
    ),
    `In all ${dollars(known)}${usd === null ? " and what is not known" : ""}, by what was charged so far. Later days cost more, as more was decided before them.`,
    "--go-on reads it, and --max-usd <dollars> stops it there.",
  ].join("\n");
}

/** The numbers, for each 100 typed messages. */
export function beforeText({ from, to, sessions, typed, repeated, against }: Before): string {
  const per = ({ count, saidThere }: Before["repeated"]) =>
    `${((count / typed) * 100).toFixed(1)} (${count}, of which ${saidThere} of a decision said in that session)`;
  return [
    `${typed} messages, typed in ${sessions} sessions from ${from} to ${to}. For each 100:`,
    `  a decision said again while it held: ${per(repeated)}`,
    `  a session corrected for going against an earlier decision: ${per(against)}`,
    `The judges differed on ${against.differed} messages, and ${against.unsure} stay unsure.`,
  ].join("\n");
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      session: { type: "string", multiple: true },
      from: { type: "string" },
      to: { type: "string" },
      sample: { type: "string" },
      "go-on": { type: "boolean" },
      "max-usd": { type: "string" },
      "without-terminal": { type: "boolean" },
    },
  });
  const { from, to } = values;
  for (const day of [from, to])
    if (day !== undefined && !/^\d{4}-\d\d-\d\d$/.test(day))
      throw new Error("Name a day as 2031-04-02.");
  const { GROVEMEMORY_CONFIG_DIR: settings = "" } = process.env;
  const sessions = values.session ?? (await connected(settings)).map(({ session }) => session);
  if (!sessions.length) throw new Error("No session is connected. Name one with --session.");
  const usage = openUsage("feeder");
  if (!usage) throw new Error("Set GROVEMEMORY_USAGE_DIR to the full path of the events' folder.");
  const sample = above0("sample", values.sample);

  const meter = new Meter(above0("max-usd", values["max-usd"]));
  const found: [string, Repository | undefined][] = [];
  const nowCalled = askOnce(askGitHub);
  const messages = await messagesIn(positionals, {
    notMine: await notMine(),
    allows: (await switches(settings)).allows,
    ...(values["without-terminal"] && { withoutTerminal: true }),
    nowCalled,
    onNameFailure: console.error,
    onGitHub: (...one) => found.push(one),
  });
  const models = meter.counted(await openModels(process.env, fetch, meter.spent));
  const record = openRecord(process.env, openRedactor(process.env, models), usage.refused);
  await saveCopies(record, positionals);
  const search = await openSearch();
  process.once("SIGINT", () => meter.stop("It was interrupted."));
  const { did, price, before } = await readBefore(
    {
      record,
      search,
      models,
      messages,
      repositories: repositoriesOf(found, await openProjects(process.env, true)),
      nowCalled,
      usage,
    },
    { sessions, from, to, timeZone: timeZoneOf(), now: new Date().toISOString() },
    {
      ...{ goOn: values["go-on"] ?? false, meter, tell: console.error },
      ...(sample !== undefined && { sample }),
    },
  ).finally(() => search.close());

  if (did) {
    const { usd, steps, stopped } = did.report;
    console.log(`Read now, for ${dollars(usd)}.`);
    const failed = steps.flatMap(({ step, failed }) =>
      Object.entries(failed).map(([why, times]) => `${step}: ${times} failed, ${why}`),
    );
    for (const line of [...failed, ...(stopped ? [stopped] : [])]) console.log(line);
    if (failed.length || stopped) process.exitCode = 1;
  }
  if (price) console.log(priceText(price));
  if (before) console.log(beforeText(before));
  if (did && "error" in did) throw did.error;
}

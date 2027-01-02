/**
 * Brings the record up to date in one go, and says what it cost:
 * `GROVEMEMORY_DIR=<folder> GROVEMEMORY_CONFIG_DIR=<folder> GROVEMEMORY_INDEX_DIR=<folder> node
 * src/dream.ts [--dry-run] [--limit <n>] [--max-usd <dollars>] [--without-terminal] <folder of logs>...`
 *
 * `stepsOf` lists the steps in their order. Each is a module of its own and can be run alone. All that
 * a run did is in the record, so the next one goes on from there, however this one ended.
 */
import { earliest } from "./order.ts";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { JUDGES, judgeSessions } from "./acted.ts";
import { type Daily, type SummaryDay, writeDays } from "./daily.ts";
import { timeZoneOf } from "./days.ts";
import { dueAgain, type Options as DecisionOptions, unread, writeDecisions } from "./decide.ts";
import { readersOf } from "./read-message.ts";
import { dueOnGitHub, lookAtGitHub, type Repositories, repositoriesOf } from "./events.ts";
import { dueDays, READERS as WATCHERS, readEvidence } from "./evidence.ts";
import { kindOf, Progress, Stopped } from "./failure.ts";
import {
  askGitHub,
  askOnce,
  type HappenedOn,
  happenedOn,
  type NowCalled,
  type Repository,
} from "./github.ts";
import type { Evidence, Item, Spending } from "./items.ts";
import { notMine } from "./not-mine.ts";
import { messagesIn, type LogFolders, type NewMessage } from "./logs.ts";
import { switches } from "./connect.ts";
import { saveCopies, saveMessages } from "./save-logs.ts";
import { type Charge, Meter } from "./meter.ts";
import { type Models, openModels } from "./models.ts";
import { Questions, questions } from "./questions.ts";
import { nameModels } from "./names.ts";
import { scanCitations } from "./citations.ts";
import { eventsOf } from "./noticed.ts";
import { openProjects, openRecord, openRedactor } from "./open.ts";
import { openUsage } from "./open-usage.ts";
import type { MemoryRecord } from "./record.ts";
import { type MemorySearch, openSearch } from "./search.ts";
import type { Usage } from "./usage.ts";

/** How often each thing is tried in one run. */
const TRIES = 3;
/** Messages saved at once. They only wait on the services. */
const AT_ONCE = 64;

export interface Step {
  name: string;
  /** What it counts. */
  of: "messages" | "decisions";
  /** The models it asks. What others charged for it before says nothing about them. */
  models: string[];
  /**
   * What waits for it in these items, and in the `ahead` messages that the steps before still have to
   * save. Undefined when the record does not say yet, as before the first message was ever read.
   */
  waiting(items: readonly Item[], ahead: number): number | undefined;
  run(progress: Progress): Promise<void>;
}

export interface Settings {
  record: MemoryRecord;
  search: MemorySearch;
  models: Models;
  /** What the logs hold. */
  messages: NewMessage[];
  feeder?: DecisionOptions["feeder"] & {
    saved(id: string): void;
    mayJudge?(): boolean;
  };
  /** The repositories that the logs name. */
  repositories: Repositories;
  nowCalled?: NowCalled;
  happened?: HappenedOn;
  /** Where it is written what sessions were given. Without it nobody judges what they did with that. */
  usage?: Usage | undefined;
  env?: NodeJS.ProcessEnv;
  /** As if it were this time, for a history that ended long ago. */
  now?: string;
}

/**
 * The steps, in their order: save what was typed, read what it settles, then check for what became of
 * the decisions that wait for something, in their session and on GitHub. Last comes what the sessions
 * did with what they were given.
 */
export function stepsOf(settings: Settings): Step[] {
  const { record, search, models, messages, repositories, usage, env, now } = settings;
  const names = nameModels(env);
  const readers = readersOf(env);
  const count = (items: readonly Item[], kind: Item["kind"]) =>
    items.filter((item) => item.kind === kind).length;
  /** How many will be asked about once all is read: as many and as often as for what was read before. */
  const askedAhead = (
    items: readonly Item[],
    ahead: number,
    isMine: (one: Evidence) => boolean,
  ): number | undefined => {
    const saved = count(items, "message");
    const toRead = unread(items).length;
    const read = saved - toRead;
    if (ahead + toRead && !read) return undefined;
    const asked = items.reduce(
      (sum, one) => sum + (one.kind === "evidence" && isMine(one) ? one.shows.length : 0),
      0,
    );
    return read ? Math.round(((ahead + toRead) * asked) / read) : 0;
  };
  return [
    {
      name: "messages",
      of: "messages",
      models: [names.finder, names.filter],
      waiting(items) {
        const saved = new Set(items.map(({ id }) => id));
        return messages.filter(({ id }) => !saved.has(id)).length;
      },
      async run(progress) {
        await saveMessages(record, messages.values(), {
          atOnce: AT_ONCE,
          progress,
          saved: settings.feeder?.saved,
        });
      },
    },
    {
      name: "decisions",
      of: "messages",
      models: Object.values(readers),
      // What waits for its second reading is on the list already.
      waiting: (items, ahead) => ahead + dueAgain(items).length + unread(items).length,
      run: (progress) =>
        writeDecisions(record, search, models, { readers, progress, feeder: settings.feeder }),
    },
    {
      name: "evidence",
      of: "decisions",
      models: Object.values(WATCHERS),
      waiting(items, ahead) {
        const due = dueDays(items, now).flat();
        const more = askedAhead(items, ahead, ({ session }) => session !== undefined);
        return more === undefined
          ? undefined
          : due.reduce((sum, day) => sum + day.asked.length, more);
      },
      run: (progress) => readEvidence(record, models, { progress, now }),
    },
    {
      name: "events",
      of: "decisions",
      models: Object.values(WATCHERS),
      waiting(items, ahead) {
        const due = dueOnGitHub(items, repositories, now);
        const more = askedAhead(items, ahead, ({ session }) => session === undefined);
        return more === undefined ? undefined : due.length + more;
      },
      run: (progress) =>
        lookAtGitHub(
          record,
          models,
          repositories,
          {
            nowCalled: settings.nowCalled ?? askGitHub,
            happenedOn:
              settings.happened ??
              happenedOn(undefined, undefined, (env ?? process.env).GROVEMEMORY_CONFIG_DIR),
          },
          {
            progress,
            now,
          },
        ),
    },
    ...(usage && (env ?? process.env).GROVEMEMORY_JUDGE !== "off"
      ? [
          {
            ...{ name: "sessions", of: "messages" as const, models: Object.values(JUDGES) },
            // It goes by the events, and they are not among the items.
            waiting: () => undefined,
            run: async (progress: Progress) =>
              judgeSessions(usage, await record.items(), models, {
                progress,
                now,
                mayJudge: settings.feeder?.mayJudge,
              }),
          },
        ]
      : []),
  ];
}

export interface Estimate {
  /** What waits for each step. Null where the record's own past says nothing about it yet. */
  steps: { step: string; waiting: number | null; of: Step["of"]; usd: number | null }[];
  /** Null when it is not known for a step. */
  usd: number | null;
}

/** What a run would do and cost, by what the same steps were charged before. Asks nothing. */
export function estimate(steps: Step[], items: readonly Item[]): Estimate {
  const past = items.filter((item) => item.kind === "spending");
  const ahead = steps[0]?.waiting(items, 0) ?? 0;
  const all = steps.map((step, at) => {
    const waiting = step.waiting(items, at ? ahead : 0) ?? null;
    const usd = waiting === null ? null : costOf(step, waiting, past);
    return { step: step.name, waiting, of: step.of, usd };
  });
  const known = all.every(({ usd }) => usd !== null);
  return { steps: all, usd: known ? all.reduce((sum, { usd }) => sum + (usd ?? 0), 0) : null };
}

function costOf({ name, models }: Step, waiting: number, past: Spending[]): number | null {
  if (!waiting) return 0;
  const same = past.filter(
    (one) => one.step === name && one.models.every(({ model }) => models.includes(model)),
  );
  const did = same.reduce((sum, one) => sum + one.did, 0);
  const usd = same.flatMap((one) => one.models).reduce((sum, charge) => sum + charge.usd, 0);
  return did ? (usd / did) * waiting : null;
}

export interface Report {
  steps: {
    step: string;
    did: number;
    of: Step["of"];
    seconds: number;
    usd: number;
    models: Charge[];
    /** What failed every time it was tried, by the kind of failure. The next run tries it again. */
    failed: Record<string, number>;
    /** What is left, for whatever reason. Null when the record cannot be read. */
    waiting: number | null;
  }[];
  /** In dollars, by model. */
  models: Record<string, number>;
  usd: number;
  seconds: number;
  /** Why it ended early. */
  stopped?: string;
}

export interface Dream {
  report: Report;
  /** What ended it, when that is not something someone asked for. */
  error?: unknown;
}

/**
 * Does the steps in their order until nothing waits, or what is left has failed each time it was
 * tried. `tell` hears of each step as it ends. Once `ending` is aborted, nothing new is begun, and what
 * was begun is finished and saved, so nothing is asked twice.
 */
export async function dream(
  steps: Step[],
  record: MemoryRecord,
  meter: Meter,
  tell: (line: string) => void = () => {},
  ending?: AbortSignal,
): Promise<Dream> {
  const lines = steps.map(({ name, of }) => ({
    ...{ step: name, did: 0, of, seconds: 0, usd: 0, failed: {} },
    models: new Map<string, Charge>(),
  }));
  const rounds = steps.map(() => new Questions());
  const progress = rounds.map(
    ({ stopped }) =>
      new Progress(TRIES, ending ? AbortSignal.any([ending, stopped.signal]) : stopped.signal),
  );
  const result: { stopped?: string; error?: unknown } = {};

  const settle = async (at: number) => {
    const [step, line, mine, round] = [steps[at], lines[at], progress[at], rounds[at]];
    if (!step || !line || !mine || !round) throw new Error("There is no such step.");
    const [from, before] = [performance.now(), mine.did];
    /** Kept however it ends, as the next estimate is made from it. */
    const keep = async () => {
      await meter.finish();
      const [did, seconds] = [mine.did - before, (performance.now() - from) / 1000];
      const charges = meter.take();
      const usd = charges.reduce((sum, charge) => sum + charge.usd, 0);
      line.did += did;
      line.seconds += seconds;
      line.usd += usd;
      for (const { model, calls, characters, usd } of charges) {
        const sum = line.models.get(model) ?? { model, calls: 0, characters: 0, usd: 0 };
        sum.calls += calls;
        sum.characters += characters;
        sum.usd += usd;
        line.models.set(model, sum);
      }
      if (did || charges.length)
        tell(`${step.name}: ${did} ${step.of}, ${seconds.toFixed(0)} s, $${usd.toFixed(4)}`);
      if (!charges.length) return;
      const id = `spending-${randomUUID()}`;
      const what = { step: step.name, did, seconds, models: charges };
      await record.add({ id, kind: "spending", saidAt: now(), ...what, text: "" });
    };
    try {
      do {
        mine.again = 0;
        await questions.run(round, () => step.run(mine));
      } while (mine.again && !mine.ending?.aborted);
      await keep();
    } catch (error) {
      await keep().catch(() => {}); // the first error says more than this one
      throw error;
    }
  };

  const from = performance.now();
  try {
    for (const at of steps.keys()) if (!ending?.aborted) await settle(at);
  } catch (error) {
    if (error instanceof Stopped) result.stopped = error.message;
    else Object.assign(result, { stopped: kindOf(error), error });
  }

  const models: Record<string, number> = {};
  for (const line of lines)
    for (const { model, usd } of line.models.values()) models[model] = (models[model] ?? 0) + usd;
  const { error, ...stopped } = result;
  const items = await record.items().catch(() => undefined);
  const report: Report = {
    steps: lines.map((line, at) => ({
      ...line,
      models: [...line.models.values()],
      failed: rounds[at]?.stopped.signal.aborted
        ? { StepRefused: 1 }
        : (progress[at]?.givenUp() ?? {}),
      waiting: (items && steps[at]?.waiting(items, 0)) ?? null,
    })),
    models,
    usd: meter.total,
    seconds: (performance.now() - from) / 1000,
    ...stopped,
  };
  return { report, ...("error" in result && { error }) };
}

/** Writes down what a run did. */
export async function noteSteps(
  usage: Usage,
  { report, error }: Dream,
  work: "saving" | "dream" = "dream",
): Promise<void> {
  const run = `run-${randomUUID()}`;
  await usage.add(
    ...report.steps.map(({ step, did, seconds, models, failed }) => ({
      ...{ kind: "dream_step" as const, run, step, did, seconds, models, failed },
    })),
  );
  if (error !== undefined) await usage.add({ kind: "failure", where: work, why: kindOf(error) });
  else if (
    !report.stopped &&
    report.steps.some((step) => step.did) &&
    report.steps.every((step) => !Object.keys(step.failed).length)
  )
    await usage.add({ kind: "health", completed: work });
}

/**
 * Writes down what a run did, what the record and the logs show since, and the days' summaries. It
 * stops nothing: what cannot be written down is worked out again after the next run.
 */
export async function noteRun(
  usage: Usage,
  record: MemoryRecord,
  { report, error }: Dream,
  messages: readonly NewMessage[],
  folders: LogFolders,
  timeZone = timeZoneOf(),
): Promise<void> {
  await noteSteps(usage, { report, error });
  try {
    const items = await record.items();
    const saved = new Set(items.map(({ id }) => id));
    const oldest: Record<string, string | undefined> = {
      messages: earliest(messages.filter(({ id }) => !saved.has(id))),
      decisions: earliest(unread(items)),
    };
    const behind = report.steps.map(({ step, waiting }) => ({
      ...{ step, waiting, ...(oldest[step] && { oldest: oldest[step] }) },
    }));
    await usage.add({ kind: "health", items: items.length, behind });
    await noteShown(usage, items, folders, timeZone);
  } catch (error) {
    await notSummedUp(usage, error);
  }
}

async function notSummedUp(usage: Usage, error: unknown) {
  console.error(`The day is not summed up: ${kindOf(error)}`);
  await usage.add({ kind: "failure", where: "summary", why: kindOf(error) });
}

/** Writes down what the record and the logs show, and sums up these days, or every one. */
export async function noteShown(
  usage: Usage,
  items: readonly Item[],
  folders: LogFolders,
  timeZone = timeZoneOf(),
  days?: SummaryDay[],
  written?: (days: Daily[]) => void,
): Promise<void> {
  // Before a log is read, so that what is written meanwhile is read the next time.
  const started = now();
  try {
    await usage.addNew(eventsOf(items));
    const { events } = await usage.events();
    const given = events.filter((event) => event.kind === "served" || event.kind === "told");
    const citedTo = events
      .flatMap((event) => (event.kind === "health" && event.citedTo) || [])
      .at(-1);
    const { cited, complete } = await scanCitations(folders, given, items, citedTo);
    if ((await usage.addNew(cited)) && complete)
      await usage.add({ kind: "health", citedTo: started });
    const summaries = await writeDays(usage, items, timeZone, days);
    written?.(summaries);
    await usage.add({ kind: "health", completed: "summary" });
  } catch (error) {
    await notSummedUp(usage, error);
  }
}

const now = () => new Date().toISOString();

/** The value of an option that is a number above zero. */
export function above0(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!(number > 0)) throw new Error(`--${name} is a number above zero.`);
  return number;
}

/** The logs can still hold messages the owner erased from the record. */
export async function withoutErased(record: MemoryRecord, messages: readonly NewMessage[]) {
  const erased = new Set(await record.erased());
  return messages.filter(({ id }) => !erased.has(id));
}

/** One scan for all the first-start previews. No model or search is opened. */
export async function previewHistory(...folders: string[]) {
  const record = openRecord();
  const items = await record.items();
  const messages = await withoutErased(
    record,
    await messagesIn(folders, {
      notMine: await notMine(),
      allows: (await switches(process.env.GROVEMEMORY_CONFIG_DIR ?? "")).allows,
    }),
  );
  return (since = "") =>
    estimate(
      stepsOf({
        record,
        messages: messages.filter(({ saidAt }) => saidAt >= since),
        repositories: repositoriesOf([]),
        models: {} as Models,
        search: {} as MemorySearch,
      }),
      items,
    );
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean" },
      limit: { type: "string" },
      "max-usd": { type: "string" },
      "without-terminal": { type: "boolean" },
    },
  });
  const limit = above0("limit", values.limit);
  const meter = new Meter(above0("max-usd", values["max-usd"]));
  const found: [string, Repository | undefined][] = [];
  const nowCalled = askOnce(askGitHub);
  const inLogs = await messagesIn(positionals, {
    ...(limit !== undefined && { limit: Math.ceil(limit) }),
    notMine: await notMine(),
    allows: (await switches(process.env.GROVEMEMORY_CONFIG_DIR ?? "")).allows,
    ...(values["without-terminal"] && { withoutTerminal: true }),
    nowCalled,
    onNameFailure: console.error,
    onGitHub: (...one) => found.push(one),
  });
  // A dry run asks nothing, so it needs no key.
  const models = values["dry-run"]
    ? ({} as Models)
    : meter.counted(await openModels(process.env, fetch, meter.spent));
  const search = values["dry-run"] ? ({} as MemorySearch) : await openSearch();
  const usage = values["dry-run"] ? undefined : openUsage("feeder");
  const timeZone = timeZoneOf();
  const record = openRecord(process.env, openRedactor(process.env, models), usage?.refused);
  if (!values["dry-run"]) await record.finishErasing();
  const messages = await withoutErased(record, inLogs);
  const steps = stepsOf({
    record,
    search,
    models,
    messages,
    repositories: repositoriesOf(found, await openProjects(process.env, true)),
    nowCalled,
    usage,
  });
  const print = (data: object) => console.log(JSON.stringify(data, null, 2));

  if (values["dry-run"]) print(estimate(steps, await record.items()));
  else {
    process.once("SIGINT", () => meter.stop("It was interrupted."));
    await saveCopies(record, positionals);
    const { report, ...ended } = await dream(steps, record, meter, console.error);
    await search.close();
    if (usage) await noteRun(usage, record, { report, ...ended }, messages, positionals, timeZone);
    print(report);
    if ("error" in ended) throw ended.error;
    if (report.stopped || report.steps.some(({ waiting }) => waiting)) process.exitCode = 1;
  }
}

/** Resources, accounting and failure reporting shared by concurrent feeder jobs. */
import { AsyncLocalStorage } from "node:async_hooks";
import { switches } from "./connect.ts";
import type { Dream } from "./dream.ts";
import { kindOf, SetupError } from "./failure.ts";
import type { HappenedOn, NowCalled } from "./github.ts";
import { SkippedItem } from "./items.ts";
import { filesOf, liveLogs } from "./logs.ts";
import { Meter } from "./meter.ts";
import type { Models } from "./models.ts";
import { openProjects } from "./open.ts";
import type { MemoryRecord } from "./record.ts";
import { type Clock, systemClock } from "./retry.ts";
import type { LocalSearch } from "./search.ts";
import { DaySpending, judgingLimit } from "./spending.ts";
import { NoAnswer, type Server } from "./sync.ts";
import type { Usage } from "./usage.ts";

export const SPENT =
  "The day's spending limit is reached, so nothing is read until the next UTC day.";

export interface Options {
  /** The folders of logs. */
  folders: string[];
  /** The settings' folder. */
  settings: string;
  /** How many dollars may be spent on a UTC day. Without it there is no limit. */
  mostUsd?: number | undefined;
  withoutTerminal?: boolean;
  /** The UTC time from which on messages are taken. Without it all are. */
  since?: string | undefined;
  /** These two are opened again when the settings change. `spent` is to hear what each call cost. */
  openModels(spent: (model: string, usd: number) => void): Promise<Models>;
  openRecord(models: Models): MemoryRecord;
  openSearch(): Promise<LocalSearch>;
  nowCalled: NowCalled;
  happened?: HappenedOn;
  usage?: Usage | undefined;
  /** The folder of the briefs, where what was erased goes too. */
  briefs?: string | undefined;
  /** Record folder beside which this machine keeps session history. */
  history?: string;
  /** Without it nothing goes to a server. */
  server?: Server | undefined;
  /** Calls back after anything was added to the record or changed in it, until it is ended. */
  hearRecord?: (changed: () => void, failed: (error: Error) => void) => () => void;
  say?: (line: string) => void;
  clock?: Clock;
}

/**
 * One run at a time. However often it is asked for during a run, exactly one more follows. `over`
 * resolves when none is under way. `run` must not throw.
 */
export function oneAtATime(run: () => Promise<void>) {
  let isAsked = false;
  let going: Promise<void> | undefined;
  const go = async () => {
    await undefined; // so all that is asked for at one moment is one run
    while (isAsked) {
      isAsked = false;
      await run();
    }
    going = undefined;
  };
  return {
    ask() {
      isAsked = true;
      going ??= go();
    },
    over: async () => going,
  };
}

export type FeedRun = Awaited<ReturnType<typeof openFeed>>;

export async function openFeed(options: Options, signal: AbortSignal) {
  const refused = new AbortController();
  const stop = AbortSignal.any([signal, refused.signal]);
  const { settings, usage } = options;
  const { say = () => {}, clock = systemClock } = options;
  const started = clock.now().toISOString();
  const folders = liveLogs(options.folders);
  await filesOf(folders, (folder) => say(`No session log is in ${folder}. Skipping it.`));

  // A long scan and a sync can overlap. Each log row sees the latest applied switches.
  const local = await switches(settings);
  const day = await DaySpending.publish(settings, options.mostUsd, clock.now);
  let allowance = 0;
  try {
    allowance = judgingLimit(settings);
  } catch {
    say(
      "Cannot read judging-limit. Judging is paused until the feeder restarts with a valid limit.",
    );
  }
  const judging = new DaySpending(settings, allowance, clock.now, "judging-spent");
  const inJudge = new AsyncLocalStorage<boolean>();
  /** That of the run that asks, as both runs use the same models, and so does the record in each. */
  const meters = new AsyncLocalStorage<Meter>();

  // A charge from either job can exhaust the budget of the active reading.
  const budget: { reader?: Meter } = {};
  const spent = (model: string, usd: number) => {
    meters.getStore()?.spent(model, usd);
    try {
      const at = clock.now();
      day.add(usd, at);
      if (inJudge.getStore()) judging.add(usd, at);
      if (day.isOver()) budget.reader?.stop(SPENT);
    } catch (error) {
      // Without a sum there is no limit to keep to.
      budget.reader?.stop(`What was spent cannot be written down: ${kindOf(error)}`);
    }
  };
  let reportedStrays = 0;
  const reportedItems = new Set<string>();
  const skipped = async ({ id, why, message }: SkippedItem) => {
    if (reportedItems.has(id)) return;
    reportedItems.add(id);
    say(message);
    await usage?.add({ kind: "health", skipped: { id, why } });
  };
  const open = async () => {
    const all = await options.openModels(spent);
    const counted = () => {
      const meter = meters.getStore() ?? new Meter();
      if (meter === budget.reader && day.isOver()) meter.stop(SPENT);
      return meter.counted(all);
    };
    const models: Models = {
      answer: (model, ask) => counted().answer(model, ask),
      choose: (model, ask) => counted().choose(model, ask),
      chooseEach: (model, ask) => counted().chooseEach(model, ask),
    };
    const record = options.openRecord(models);
    record.onSkipped = skipped;
    record.onStrays = async (count) => {
      if (count === reportedStrays) return;
      reportedStrays = count;
      if (count) say(`Stray files in the record: ${count}.`);
      await usage?.add({ kind: "health", strays: count });
    };
    return {
      models,
      record,
      project: await openProjects({ ...process.env, GROVEMEMORY_CONFIG_DIR: settings }, true),
    };
  };
  let opened = await open();
  /** One handle for the reader and the sender, opened when the first of them needs it. */
  let searching: Promise<LocalSearch> | undefined;
  const search = () =>
    (searching ??= options.openSearch().catch((error) => {
      searching = undefined;
      throw error;
    }));
  let last = "";
  const sayOnce = (line: string) => {
    if (line !== last) say(line);
    last = line;
  };
  const fail = async (where: string, error: unknown) => {
    if (error instanceof SkippedItem) return skipped(error);
    const why = kindOf(error);
    if (error instanceof NoAnswer) {
      const { code, request } = error;
      sayOnce(`${where}: ${why}${code ? `, ${code}` : ""}, ${request}`);
      await usage?.add({ kind: "failure", where, why, request, ...(code && { code }) });
      return;
    }
    sayOnce(`${where}: ${error instanceof SetupError ? error.message : why}`);
    await usage?.add({ kind: "failure", where, why });
  };
  /** Says what failed in a run. True when something did. */
  const hasFailed = (where: string, { report, error }: Dream) => {
    if (error instanceof SetupError) sayOnce(`${where}: ${error.message}`);
    else if (error !== undefined) sayOnce(`${where}: ${kindOf(error)}`);
    const kinds = report.steps.flatMap(({ step, failed }) => {
      if (!failed.StepRefused) return Object.entries(failed);
      say(
        `${step}: the model service refused the first ten questions. Pausing this step for an hour.`,
      );
      return [];
    });
    for (const [kind, times] of kinds) sayOnce(`${where}: ${times} failed, ${kind}`);
    return error !== undefined || kinds.length > 0;
  };

  return {
    options,
    stop,
    refused,
    say,
    clock,
    started,
    folders,
    local,
    day,
    judging,
    inJudge,
    meters,
    budget,
    fail,
    sayOnce,
    hasFailed,
    search,
    closeSearch: async () => (await searching)?.close(),
    get opened() {
      return opened;
    },
    async reopen() {
      opened = await open();
    },
  };
}

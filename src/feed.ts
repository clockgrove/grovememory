/**
 * Keeps the record up to date by itself, until it is stopped:
 * `GROVEMEMORY_DIR=<folder> GROVEMEMORY_CONFIG_DIR=<folder> GROVEMEMORY_INDEX_DIR=<folder> node
 * src/feed.ts [--max-usd-a-day <dollars>] [--since <time> | --all | --search-only] [--without-terminal]
 * [<folder of logs>...]`
 *
 * It decides only when the steps of `src/dream.ts` run. A log that grows has its new messages saved.
 * What is new in the record, and a new day, have the other steps run. The two go on side by side, each
 * one run at a time, so what is typed is saved while models read or fail. With a server's address, a
 * third keeps the record there in step in the same way.
 */
import { mkdirSync, watch } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { momentOf, timeZoneOf } from "./days.ts";
import { above0 } from "./dream.ts";
import { openFeed, type Options } from "./feed-run.ts";
import { askGitHub } from "./github.ts";
import { liveLogs } from "./logs.ts";
import { collectHistory, scoringFailure, watchHistory } from "./history-worker.ts";
import { isOff } from "./hook.ts";
import { listen } from "./listen.ts";
import { openModels } from "./models.ts";
import { folderIn, openRecord, openRedactor } from "./open.ts";
import { openUsage } from "./open-usage.ts";
import { createReader } from "./reading.ts";
import { nextDay } from "./retry.ts";
import { createSaver } from "./saving.ts";
import { openSearch } from "./search.ts";
import { requestedWords, saveWords } from "./search-words.ts";
import { createSender } from "./sending.ts";
import { LocalFolder, privateWrites, repairModes } from "./storage.ts";
import { openServer } from "./sync.ts";
import { piWarning } from "./pi-roam.ts";
import { watchLogs } from "./watch.ts";
export { oneAtATime, type Options } from "./feed-run.ts";
export { DaySpending } from "./spending.ts";

/** What can be put right in the settings' folder while it runs. */
const SETTINGS = [
  "keep.txt",
  "keep-found.txt",
  "remove.txt",
  "ai-gateway-key",
  "openrouter-key",
  "server-key",
];

/** Feeds until stopped or refused by another record’s server, and then until what was begun is saved. Throws when it cannot start. */
export async function feed(options: Options, signal: AbortSignal): Promise<void> {
  const run = await openFeed(options, signal);
  const { clock, stop, folders, fail } = run;
  const { settings, server, usage } = options;
  const read = () => reader.ask();
  // Even a record with an id may still need to claim a new server.
  let subscription: string | undefined;
  const bound = (id: string) => {
    if (!usage || subscription === id) return;
    subscription = id;
    line?.reopen();
  };
  const sender = createSender(run, read, () => saver.extracts.ask(), bound);
  const { requestRound } = sender;
  let history: ReturnType<typeof collectHistory> | undefined;
  const saver = createSaver(run, {
    read,
    interrupt: () => reader.interrupt(),
    requestRound,
    beforeExtract: () => history?.beforeExtract(),
  });
  const reader = createReader(run, saver, requestRound);

  let cancelDay = () => {};
  /** A day that is over can be read whole. What a watch missed, and what failed, is looked at again. */
  const awaitNewDay = () => {
    const now = clock.now();
    cancelDay = clock.after(nextDay(now) - now.getTime(), () => {
      if (!options.server) saver.extracts.ask();
      saver.newDay();
      reader.ask();
      sender.compareAll();
      line?.again();
      awaitNewDay();
    });
  };

  const ended = Promise.withResolvers<void>();
  stop.addEventListener("abort", () => ended.resolve(), { once: true });
  if (stop.aborted) ended.resolve();
  const unwatch = watchLogs(folders.roots, saver.changed, ended.reject);
  const watcher = watch(settings, async (_, name) => {
    if (name === "not-mine") saver.ask();
    if (name === "sessions" || name === "origins" || name === "automatic") requestRound();
    if (name === "off" || name === null) {
      requestRound();
      if (await isOff(settings)) reader.interrupt();
      else reader.ask();
    }
    if (name === null || SETTINGS.includes(name)) {
      saver.reload();
      requestRound();
      line?.again();
    }
  });
  watcher.on("error", ended.reject);
  let line: ReturnType<typeof listen> | undefined;
  if (options.history)
    history = collectHistory(
      {
        record: options.history,
        decisionsSince: options.since ?? "",
        settings,
        roots: folders.roots,
        withoutTerminal: options.withoutTerminal,
      },
      options.say ?? console.error,
    );
  const unhear = options.server && options.hearRecord?.(sender.ask, ended.reject);
  try {
    awaitNewDay();
    if (!options.server) saver.extracts.ask();
    saver.ask();
    sender.ask();
    line =
      server &&
      listen({
        open: () => server.open(subscription),
        clock,
        changed: requestRound,
        ...(usage && {
          searched: async (data: string, reply: (data: string) => void) => {
            const { record, models } = run.opened;
            if (!subscription || subscription !== (await record.syncId())) return;
            if (Object.hasOwn(JSON.parse(data), "request")) {
              const answer = await requestedWords(usage.storage, data);
              if (answer && subscription === (await record.syncId())) reply(answer);
              return;
            }
            await saveWords(
              usage.storage,
              openRedactor({ ...process.env, GROVEMEMORY_CONFIG_DIR: settings }, models),
              data,
            );
          },
        }),
        failed: (error) => void fail("server", error),
      });
    await ended.promise;
  } finally {
    const closingHistory = history?.stop();
    unwatch();
    unhear?.();
    line?.end();
    watcher.close();
    cancelDay();
    await saver.extracts.over();
    await saver.over();
    await reader.over();
    await sender.over();
    sender.stop();
    saver.stop();
    await reader.close();
    await closingHistory;
  }
}

/**
 * Keeps every other feeder from this record until it is released or this process ends, however it
 * ends. Undefined when one has it already.
 */
export function onlyFeeder(record: string, others: string[] = []): { release(): void } | undefined {
  privateWrites();
  for (const folder of [record, ...others]) repairModes(folder);
  mkdirSync(record, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(record, "feeding"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if ((error as { errcode?: number }).errcode === 5) return undefined; // SQLITE_BUSY
    throw error;
  }
  return { release: () => lock.close() };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "max-usd-a-day": { type: "string" },
      since: { type: "string" },
      all: { type: "boolean" },
      "search-only": { type: "boolean" },
      "without-terminal": { type: "boolean" },
    },
  });
  const [folder, settings] = [
    folderIn(process.env, "GROVEMEMORY_DIR"),
    folderIn(process.env, "GROVEMEMORY_CONFIG_DIR"),
  ];
  const mostUsd = above0("max-usd-a-day", values["max-usd-a-day"]);
  let since: string | undefined;
  try {
    if (values.since !== undefined) since = momentOf(values.since, timeZoneOf());
  } catch (cause) {
    throw new Error("--since is a day, or a time with its zone such as 2031-04-01T09:00Z.", {
      cause,
    });
  }
  if (values.all && since) throw new Error("Choose either --all or --since.");
  const searchOnly = values["search-only"];
  if (searchOnly && (values.all || since || mostUsd))
    throw new Error("--search-only takes no start date or spending limit.");
  if (!searchOnly && !values.all && !since && !(await openRecord().items()).length) {
    console.error(
      "The record is empty, so choose --since <time> or --all, or run grovememory setup.",
    );
    process.exit(1);
  }
  const usage = searchOnly ? undefined : openUsage("feeder");
  const others = ["GROVEMEMORY_USAGE_DIR", "GROVEMEMORY_INDEX_DIR"]
    .filter((name) => process.env[name])
    .map((name) => folderIn(process.env, name));
  const only = onlyFeeder(folder, others);
  if (!only) {
    console.error("Another feeder keeps this record up to date already.");
    process.exit(1);
  }
  const stop = new AbortController();
  const end = () => {
    stop.abort();
    // Another signal ends it at once.
    for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, end);
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, end);
  if (searchOnly) {
    let first = true;
    await watchHistory(
      {
        record: folder,
        decisionsSince: false,
        settings,
        roots: liveLogs(positionals).roots,
        withoutTerminal: values["without-terminal"] ?? false,
      },
      stop.signal,
      (status) => {
        if (status === "pi-unavailable") console.error(piWarning);
        else if (status.startsWith("OpenCode ")) console.error(status);
        else if (status === "scoring-failed") console.error(scoringFailure);
        else if (status === "failed")
          console.error("Could not update session history. Will try again.");
        else if (first) {
          console.error("First session history scan complete.");
          first = false;
        }
      },
    );
  } else
    await feed(
      {
        ...{ folders: positionals, settings, mostUsd, since, usage, nowCalled: askGitHub },
        withoutTerminal: values["without-terminal"] ?? false,
        openModels: (spent) => openModels(process.env, fetch, spent),
        openRecord: (models) =>
          openRecord(process.env, openRedactor(process.env, models), usage?.refused),
        openSearch: () => openSearch(),
        history: folder,
        briefs: process.env.GROVEMEMORY_BRIEF_DIR,
        server: openServer(settings),
        hearRecord: (...heard) => new LocalFolder(folder).watch(...heard),
        say: console.error,
      },
      stop.signal,
    );
  only.release();
  process.exit(); // a connection to a server that is gone would keep it here for a while
}

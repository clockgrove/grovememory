/** Tracks log positions, pending messages and retries of live and historical saves. */
import { pruneOrigins } from "./connect.ts";
import { unread as unreadIn } from "./decide.ts";
import { dream, noteSteps, type Step, stepsOf } from "./dream.ts";
import { repositoriesOf } from "./events.ts";
import { saveExtracts } from "./extracts.ts";
import { type FeedRun, oneAtATime } from "./feed-run.ts";
import { type Answered, askLess, happenedOn, type NowCalled, type Repository } from "./github.ts";
import { notMine } from "./not-mine.ts";
import { Known, messagesFrom, type NewMessage, scanLogs } from "./logs.ts";
import { Meter } from "./meter.ts";
import { earliest, inOrder } from "./order.ts";
import { Pauses, Retry } from "./retry.ts";
import { saveCopy, saveRewind } from "./save-logs.ts";
import type { MemorySearch } from "./search.ts";
import { forEach } from "./workers.ts";

/** For counting what waits before the index is open. No step searches when it only counts. */
const NOTHING_FOUND: MemorySearch = { search: async () => [], close: async () => {} };

interface OnSave {
  read(): void;
  interrupt(): boolean;
  requestRound(): void;
  beforeExtract?(): Promise<void> | undefined;
}

export function createSaver(
  run: FeedRun,
  { read, interrupt, requestRound, beforeExtract }: OnSave,
) {
  const { options, clock, started, folders, local, stop, meters, say, fail, hasFailed } = run;
  const { settings, usage, happened, since, withoutTerminal = false } = options;
  /** Inspect growth alongside a long history save. Only user messages interrupt it. */
  let inspect: (() => void) | undefined;
  let importing: AbortController | undefined;
  let isStale = false;
  let known = new Known();
  const called = new Map<string, Answered | undefined>();
  /** GitHub is asked again each day, and its last answer counts while it gives none. */
  let lookup: { error?: unknown } | undefined;
  const nowCalled: NowCalled = async (address) => {
    try {
      called.set(address, await options.nowCalled(address));
      lookup ??= {};
    } catch (error) {
      lookup = { error };
      if (!called.has(address)) throw error;
    }
    return called.get(address);
  };
  const mayPush = askLess(options.nowCalled, clock.now);
  const found = new Map<string, [string, Repository | undefined]>();
  const onGitHub = (project: string, repository: Repository | undefined) =>
    void found.set(`${project} ${repository?.id}`, [project, repository]);

  /** How far each log is read. It is not kept: the first scan reads all, and the record knows what it has. */
  const places = new Map<string, number>();
  /** The logs of which is saved whether they are a copy. */
  const settled = new Set<string>();
  /** The logs to read next, and those that could not be read and wait for another try. */
  const grown = new Set<string>();
  const unread = new Set<string>();
  /** Read and not saved yet. */
  const waiting = new Map<string, NewMessage>();
  let [isAll, isFirst] = [true, true];

  /** Live saves that exhausted their tries. History can continue until the retry. */
  const pauses = new Pauses();
  const deferred = new Set<string>();
  /** More of the import remains to save before the reader can settle new decisions. */
  let resume = false;
  const steps = (messages = [...waiting.values()], search = NOTHING_FOUND): Step[] =>
    stepsOf({
      ...{ ...run.opened, search, now: clock.now().toISOString() },
      feeder: {
        saved: (id) => waiting.delete(id),
        savingHistory: resume,
        mayJudge: () => !run.judging.isOver(),
      },
      messages: messages.sort(inOrder),
      repositories: repositoriesOf(
        [
          ...found.values(),
          ...known.unanswered.values().map((project): [string, undefined] => [project, undefined]),
        ],
        run.opened.project,
      ),
      nowCalled: mayPush,
      happened: happened ?? happenedOn(undefined, undefined, settings),
      ...(usage && { usage }),
    });

  /** That it is at work, and what waits for each step. */
  const showHealth = async () => {
    if (!usage) return;
    const items = await run.opened.record.items();
    const oldest: Record<string, string | undefined> = {
      messages: earliest(waiting.values()),
      decisions: earliest(unreadIn(items)),
    };
    const behind = steps().map((step) => ({
      ...{ step: step.name, waiting: step.waiting(items, 0) ?? null },
      ...(oldest[step.name] && { oldest: oldest[step.name] }),
    }));
    await usage.add({ kind: "health", items: items.length, behind });
  };

  /** Reads what the logs grew by, and saves the messages in it. */
  let skipped = 0;
  const capture = async () => {
    const from = clock.now().getTime();
    const again = saving.isDue || isAll;
    let [failed, news, isNew] = [false, again || resume || retryLive.isDue, isFirst];
    saving.isDue = false;
    try {
      if (isStale) {
        isStale = false;
        await run.reopen();
        [news, isNew] = [true, true];
      }
      await run.opened.record.finishErasing();
      if (again) for (const path of unread) grown.add(path);
    } catch (error) {
      failed = true;
      await fail("messages", error);
    }
    const { record } = run.opened;
    const scripted = await notMine(settings);
    for (const [id, message] of waiting) {
      if (!scripted(message.text)) continue;
      waiting.delete(id);
      deferred.delete(id);
      skipped++;
    }
    const scan = async (retry = false) => {
      if (isAll) {
        isAll = false;
        try {
          const { files: logs, complete, conversations } = await scanLogs(folders);
          for (const path of logs) grown.add(path);
          if (complete) await pruneOrigins(settings, logs, conversations);
        } catch (error) {
          failed = true;
          await fail("messages", error);
        }
      }
      known.retryFolders();
      const { allows } = local;
      const paths = [...grown].filter((path) => retry || !unread.has(path));
      grown.clear();
      for (const path of paths) {
        if (stop.aborted) return;
        try {
          if (!settled.has(path) && (await saveCopy(record, path, { growing: true, since })))
            settled.add(path);
          const withdrawn: NewMessage[] = [];
          const how = {
            notMine: scripted,
            rewound: async (id: string, at: string, source: NewMessage) => {
              await saveRewind(record, id, at);
              withdrawn.push(source);
            },
            hasLegacy: async (id: string) => waiting.has(id) || record.knows(id),
            allows,
            withoutTerminal,
            since,
            known,
            nowCalled,
            onGitHub,
          };
          const { messages, end } = await messagesFrom(path, places.get(path) ?? 0, how, (what) => {
            if (what === "written by a script") skipped++;
          });
          messages.push(...withdrawn);
          // What stops this program can stop `git` too, which then has not said where a session works.
          if (stop.aborted) return;
          const now = clock.now().toISOString();
          // Check history in parallel, but queue the first occurrence of each message in log order.
          const missing = new Set<string>();
          await forEach(
            messages,
            8,
            async ({ id }) => {
              if (!waiting.has(id) && !(await record.knows(id))) missing.add(id);
            },
            stop,
          );
          if (stop.aborted) return;
          for (const message of messages)
            if (missing.delete(message.id)) {
              // A watched log may already have grown when the first scan reaches it.
              if (places.has(path) || (message.saidAt >= started && message.saidAt <= now)) {
                message.live = true;
                importing?.abort();
                if (interrupt()) isNew = true;
              }
              deferred.clear();
              waiting.set(message.id, message);
              news = true;
            }
          places.set(path, end);
          unread.delete(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            for (const all of [places, settled, unread]) all.delete(path);
            continue;
          }
          unread.add(path);
          failed = true;
          await fail("messages", error);
        }
      }
    };
    await scan(again);
    if (lookup) {
      if ("error" in lookup) await fail("github_names", lookup.error);
      else await usage?.add({ kind: "health", completed: "github_names" });
      lookup = undefined;
    }
    if (isFirst && waiting.size && unreadIn(await record.items()).some((one) => one.live)) {
      resume = true;
      read();
    }
    if (again || retryLive.isDue || isNew) deferred.clear();
    isFirst = false;

    const pendingCount = waiting.size - deferred.size;
    if (resume && !pendingCount) {
      resume = false;
      isNew = true;
    }
    if (pendingCount && news && !pauses.has("messages")) {
      const available = [...waiting.values()].filter(({ id }) => !deferred.has(id));
      const fresh = available.filter((one) => one.live);
      const batch = fresh.length ? fresh : available;
      const hasHistory = batch.length < available.length;
      const save = steps(batch).slice(0, 1);
      const meter = new Meter();
      const growth = oneAtATime(scan);
      if (!fresh.length) {
        importing = new AbortController();
        inspect = growth.ask;
        if (grown.size || isAll) inspect();
      }
      const signal = importing ? AbortSignal.any([stop, importing.signal]) : stop;
      const done = await meters
        .run(meter, () => dream(save, record, meter, say, signal))
        .finally(async () => {
          inspect = undefined;
          await growth.over();
          importing = undefined;
        });
      const saveFailed = hasFailed("messages", done);
      if (done.report.steps[0]?.failed.StepRefused) {
        pauses.start("messages", clock, () => {
          saving.isDue = true;
          saver.ask();
        });
        resume = false;
        isNew = true;
      }
      // Live failures have their own retry so the history save can run meanwhile.
      if (saveFailed && !fresh.length) failed = true;
      if (usage) await noteSteps(usage, done, "saving");
      if (pauses.has("messages")) {
        retryLive.stop();
      } else if (signal.aborted) {
        if (!stop.aborted) {
          resume = true;
          saver.ask();
        }
        return;
      } else {
        if (fresh.length) {
          for (const { id } of fresh) if (waiting.has(id)) deferred.add(id);
          retryLive.ended(deferred.size > 0, from);
        }
        isNew ||= resume || done.report.steps.some(({ did }) => did);
        resume = hasHistory || (waiting.size > deferred.size && !failed);
        if (resume) saver.ask();
      }
    }
    if (isNew) {
      interrupt();
      read();
      requestRound(); // so that the day's numbers there are those of now
    }
    // Between its tries, what failed before still waits for its time.
    if (failed || news) {
      if (!failed && !resume && !unread.size && !waiting.size && !stop.aborted)
        await usage?.add({ kind: "health", completed: "messages" });
      if (!resume)
        saving.ended(
          failed || unread.size > 0 || (!pauses.has("messages") && waiting.size > deferred.size),
          from,
        );
      await showHealth();
    }
  };

  const saver = oneAtATime(async () => {
    const from = clock.now().getTime();
    try {
      await capture();
    } catch (error) {
      await fail("messages", error);
      saving.ended(true, from);
    } finally {
      if (skipped) say(`written by a script: ${skipped}`);
      skipped = 0;
    }
  });
  const saving = new Retry(clock, saver.ask);
  const retryLive = new Retry(clock, () => {
    importing?.abort();
    saver.ask();
  });

  // Like message saves, redaction counts toward daily spending but can continue at the limit.
  const extracts = oneAtATime(async () => {
    if (!usage || stop.aborted) return;
    try {
      await saveExtracts(
        run.opened.record,
        usage,
        folders,
        settings,
        local.allows,
        stop,
        since,
        clock.now().getTime(),
        beforeExtract,
      );
    } catch (error) {
      await fail("messages", error);
    }
  });

  return {
    ...saver,
    extracts,
    changed(path?: string) {
      if (path) grown.add(path);
      else isAll = true;
      if (inspect) inspect();
      else saver.ask();
    },
    reload() {
      isStale = true;
      saver.ask();
    },
    newDay() {
      known = new Known();
      isAll = true;
      saver.ask();
    },
    pending: () => [...waiting.values()],
    readingSteps: (search: MemorySearch) =>
      steps(undefined, search).slice(1, resume ? 2 : undefined),
    showHealth,
    stop() {
      pauses.stop();
      saving.stop();
      retryLive.stop();
    },
  };
}
export type Saver = ReturnType<typeof createSaver>;

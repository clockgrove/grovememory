/** Owns the active reading, search handle, daily reports and retry. */
import { dream, noteRun, noteSteps } from "./dream.ts";
import { type FeedRun, oneAtATime, SPENT } from "./feed-run.ts";
import { isOff } from "./hook.ts";
import { Meter } from "./meter.ts";
import { dayOf, Pauses, Retry } from "./retry.ts";
import type { Saver } from "./saving.ts";
import type { MemorySearch } from "./search.ts";

export function createReader(run: FeedRun, saver: Saver, requestRound: () => void) {
  const { options, clock, folders, stop, day, meters, budget, say, sayOnce, fail, hasFailed } = run;
  const { settings, usage } = options;
  const pauses = new Pauses();
  let active: AbortController | undefined;
  let search: MemorySearch | undefined;
  /** What a run did and the logs show is being written down. */
  let noting: Promise<void> | undefined;
  /** The day the limit was last said on, and the one that began with all that a run can show. */
  let [saidOn, notedOn] = ["", ""];
  /** Does all steps but the saving. */
  const read = async () => {
    const from = clock.now().getTime();
    const [meter, ending] = [new Meter(), new AbortController()];
    active = ending;
    budget.reader = meter;
    let failed = false;
    try {
      if (stop.aborted || (await isOff(settings))) return;
      if (!day.isOver()) {
        search ??= await options.openSearch();
        const others = saver.readingSteps(search).filter(({ name }) => !pauses.has(name));
        const sessions = others.find(({ name }) => name === "sessions");
        if (sessions) {
          const judge = sessions.run;
          sessions.run = (progress) => run.inJudge.run(true, () => judge(progress));
        }
        const signal = AbortSignal.any([stop, ending.signal]);
        const { record } = run.opened;
        const done = await meters.run(meter, () => dream(others, record, meter, say, signal));
        for (const { step, failed } of done.report.steps)
          if (failed.StepRefused) pauses.start(step, clock, reader.ask);
        failed = hasFailed("reading", done);
        const { stopped } = done.report;
        if (stopped && !failed && stopped !== SPENT) {
          failed = true;
          sayOnce(`reading: ${stopped}`);
        }
        const today = dayOf(clock.now());
        if (usage && notedOn !== today && !signal.aborted) {
          // It reads every log that changed, which is too much after each message, and to wait for.
          notedOn = today;
          noting = noteRun(usage, record, done, saver.pending(), folders).catch((error) => {
            notedOn = "";
            return fail("reading", error);
          });
        } else if (usage) await noteSteps(usage, done);
        if (!failed && !stopped && !signal.aborted)
          await usage?.add({ kind: "health", completed: "reading" });
      }
      if (day.isOver() && saidOn !== dayOf(clock.now())) {
        saidOn = dayOf(clock.now());
        say(SPENT);
      }
      await saver.showHealth();
      requestRound();
    } catch (error) {
      failed = true;
      await fail("reading", error);
    } finally {
      active = undefined;
      budget.reader = undefined;
      rereading.ended(failed, from);
    }
  };

  const reader = oneAtATime(read);
  const rereading = new Retry(clock, reader.ask);

  return {
    ...reader,
    interrupt() {
      active?.abort();
      return active !== undefined;
    },
    async over() {
      await reader.over();
      await noting;
    },
    async close() {
      pauses.stop();
      rereading.stop();
      await search?.close();
    },
  };
}

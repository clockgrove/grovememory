/** Keeps one sync across send-only, incremental and full rounds. */
import { dayIn, daysBefore, timeZoneOf } from "./days.ts";
import { noteShown } from "./dream.ts";
import { type FeedRun, oneAtATime } from "./feed-run.ts";
import { Retry } from "./retry.ts";
import { AnotherComputer, Sync } from "./sync.ts";

export function createSender(
  run: FeedRun,
  read: () => void,
  extract: () => void,
  bound?: (id: string) => void,
) {
  const { options, clock, folders, stop, local, refused, fail } = run;
  const { settings, usage } = options;
  const sync = new Sync();
  let refreshing = false;
  let [toReceive, toCompare] = [true, true];
  /** Sends what is new, and looks at what the server has when something may have changed. */
  const send = async () => {
    if (!options.server || stop.aborted) return;
    const from = clock.now();
    const [receive, all] = [toReceive, toCompare];
    [toReceive, toCompare] = [false, false];
    let failed: boolean;
    const { record } = run.opened;
    let needsRefresh = false;
    const note = async () => {
      if (!usage) return;
      // Full sync has applied switches and downloaded the server’s tool events.
      if (all) extract();
      const zone = timeZoneOf();
      const today = dayIn(zone, clock.now().toISOString());
      const days = all ? undefined : [{ ifPresent: daysBefore(today, 1) }, today];
      await noteShown(usage, await record.items(), folders, zone, days, (summaries) => {
        needsRefresh = summaries.some(({ health }) =>
          health.outages?.some(
            ({ where, end }) => !end && (where === "server" || where === "summary"),
          ),
        );
      });
    };
    try {
      let reported = false;
      const report = (error: unknown) => {
        reported = true;
        return fail("server", error);
      };
      const { isNew, hasFailed } = await sync.run({
        ...{
          ask: await options.server.ask(stop),
          record,
          bound,
          usage: usage?.storage,
          briefs: options.briefs,
          history: options.history,
          search: run.search,
          settings,
          local,
          mostUsd: options.mostUsd,
          judgingLimit: run.judging.limit,
          now: from,
        },
        ...{ receive, all, note, stop, isAsked: () => toReceive, fail: report },
      });
      failed = hasFailed;
      if (receive && !failed && !reported && !sync.unresolved && !stop.aborted && !toReceive) {
        await usage?.add({ kind: "health", completed: "server" });
        // The summary was sent before this success. Send its recovery once, even
        // if usage storage cannot keep the completion and the next summary is stale.
        refreshing = needsRefresh && !refreshing;
        if (refreshing) requestRound();
      } else if (receive) refreshing = false;
      if (isNew) read();
    } catch (error) {
      if (stop.aborted) return;
      if (error instanceof AnotherComputer) {
        refused.abort();
        return fail("server", error);
      }
      failed = true;
      toReceive ||= receive;
      toCompare ||= all;
      await fail("server", error);
    }
    resending.ended(failed, from.getTime());
  };
  const requestRound = () => {
    toReceive = true;
    sender.ask();
  };

  const sender = oneAtATime(send);
  const resending = new Retry(clock, requestRound);

  return {
    ...sender,
    requestRound,
    compareAll() {
      toCompare = true;
      requestRound();
    },
    stop: () => resending.stop(),
  };
}

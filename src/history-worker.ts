import { piRoot, piWarning } from "./pi-roam.ts";
import { searchRoots } from "./agents.ts";
import { fork } from "node:child_process";
import { watchLogs } from "./watch.ts";
import { constants, setPriority } from "node:os";

import { isOff } from "./connect.ts";
import { HistoryFill, type Scan } from "./history-store.ts";
import { privateWrites } from "./storage.ts";
import { rerankPool } from "./rerank-config.ts";
import { scorePriority, serveScores } from "./rerank-service.ts";

export const scoringFailure =
  "Could not start the local scoring socket. Searches will use ordinary ordering.";

/** Give the OS a separate process to schedule behind both saving and deciding. */
export function collectHistory(scan: Scan, say: (line: string) => void) {
  const child = fork(import.meta.filename, ["--history-only"], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const closed = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()).once("error", () => resolve()),
  );
  child.on("error", () => say("Could not start session history."));
  child.on("message", (status) => {
    if (typeof status === "string" && status.startsWith("OpenCode ")) say(status);
    if (status === "pi-unavailable") say(piWarning);
    if (typeof status === "object" && status && "warning" in status) say(String(status.warning));
    if (status === "scoring-failed") say(scoringFailure);
    if (status === "failed") say("Could not update session history. Will try again.");
  });
  child.send(scan);
  // The listener shares only its pending request count with the excerpt writer.
  // Keep the lower-priority history scan in its own process.
  const priority = scorePriority();
  const ready = rerankPool()
    ? serveScores(undefined, undefined, priority).catch(() => say(scoringFailure))
    : Promise.resolve();
  return {
    ready,
    beforeExtract: priority.beforeExtract,
    async stop() {
      if (child.connected) child.disconnect();
      const stop = await ready;
      await stop?.();
      await closed;
    },
  };
}

export const discoveryDelay = (ms: number) => Math.max(30_000, Math.ceil(100 * ms));

if (import.meta.main && process.send) {
  privateWrites();
  const stop = new AbortController();
  function end() {
    stop.abort();
    if (process.connected) process.disconnect();
  }
  process.on("disconnect", end);
  process.on("SIGTERM", end);
  process.once("message", async (scan: Scan) => {
    await watchHistory(scan, stop.signal, (status) => {
      if (process.connected) process.send?.(status);
    });
  });
}

export async function watchHistory(
  scan: Scan,
  signal: AbortSignal,
  report: (
    status: "pi-unavailable" | "done" | "failed" | "scoring-failed" | `OpenCode ${string}`,
  ) => void,
) {
  let wake: (() => void) | undefined;
  signal.addEventListener("abort", () => wake?.(), { once: true });
  scan = { ...scan, roots: [...new Set([...scan.roots, ...searchRoots()])] };
  let warned = false;
  const fill = new HistoryFill({
    piRoot: piRoot(),
    ...scan,
    service: true,
    report,
    onUnavailable() {
      if (!warned) report("pi-unavailable");
      warned = true;
    },
  });
  const stopScoring =
    process.argv[2] !== "--history-only" && rerankPool()
      ? await serveScores().catch(() => report("scoring-failed"))
      : undefined;
  // Start the scoring listener before lowering the history writer’s priority.
  setPriority(0, constants.priority.PRIORITY_LOW);
  // The system says which log was written to, so a new line is read as it lands. Where it
  // cannot watch, and for what a watch misses, every log is asked about as before.
  let named = new Set<string>();
  let due = 0;
  const unwatch = watchLogs(
    scan.roots,
    (path) => {
      if (!path) return;
      if (!fill.changed(path)) named.add(path);
      wake?.();
    },
    () => {
      // The scheduled scan also covers a missed event or a lost watch.
    },
    true,
  );
  while (!signal.aborted) {
    const full = performance.now() >= due;
    if (full) warned = false;
    const only = full ? undefined : named;
    named = new Set();
    try {
      if (!(await isOff(scan.settings))) await fill.pass(signal, only);
      report("done");
    } catch {
      if (!signal.aborted) report("failed");
    }
    if (full) due = performance.now() + discoveryDelay(fill.listMs);
    if (signal.aborted) break;
    if (!named.size) {
      const waited = Promise.withResolvers<void>();
      const timer = setTimeout(
        waited.resolve,
        Math.min(2147483647, Math.max(0, due - performance.now())),
      );
      wake = waited.resolve;
      await waited.promise;
      wake = undefined;
      clearTimeout(timer);
    }
  }
  unwatch();
  await fill.close();
  await stopScoring?.();
}

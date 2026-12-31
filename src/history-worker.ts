import { fork } from "node:child_process";
import { constants, setPriority } from "node:os";
import { isOff } from "./connect.ts";
import { type Scan, scanHistory } from "./history-store.ts";
import { privateWrites } from "./storage.ts";

/** Give the OS a separate process to schedule behind both saving and deciding. */
export function collectHistory(scan: Scan, say: (line: string) => void) {
  const child = fork(import.meta.filename, [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const closed = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()).once("error", () => resolve()),
  );
  child.on("error", () => say("Could not start session history."));
  child.on("message", (status) => {
    if (status === "failed") say("Could not update session history. Will try again.");
  });
  child.send(scan);
  return () => {
    if (child.connected) child.disconnect();
    return closed;
  };
}

if (import.meta.main && process.send) {
  privateWrites();
  setPriority(0, constants.priority.PRIORITY_LOW);
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  function end() {
    stop.abort();
    clearTimeout(timer);
    if (process.connected) process.disconnect();
  }
  process.on("disconnect", end);
  process.on("SIGTERM", end);
  process.once("message", async (scan: Scan) => {
    async function pass() {
      try {
        if (!(await isOff(scan.settings))) await scanHistory(scan, stop.signal);
        if (process.connected) process.send?.("done");
      } catch {
        if (process.connected) process.send?.("failed");
      }
      if (!stop.signal.aborted) timer = setTimeout(pass, 30000);
    }
    await pass();
  });
}

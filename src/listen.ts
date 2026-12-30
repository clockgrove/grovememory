/**
 * The feeder's open connection to the server, on which the server says that something changed there,
 * and optionally sends searches for redaction. On every new connection the feeder checks for changes.
 *
 * A network can go without a sign. So this side asks at times whether the other is there, and takes a
 * connection without an answer for lost. The server answers without waking up, and sees by it too that
 * the feeder runs.
 */
import { type Clock, Retry } from "./retry.ts";

/** How often it asks, in milliseconds. It is how late a dead connection is noticed, and nothing waits for it. */
const ASKS = 30_000;
/** Without a word for this long, either side takes the other for gone. */
export const GONE = 2 * ASKS;
export const PING = "ping";
export const PONG = "pong";

class NoConnection extends Error {
  override name = "NoConnection";
}

/**
 * `changed` is called when something may have changed there. `failed` hears of each connection that
 * could not be made. `again` makes one now if there is none.
 */
export function listen({
  open,
  clock,
  changed,
  failed,
  searched,
}: {
  open: () => Promise<WebSocket>;
  clock: Clock;
  changed: () => void;
  searched?: (data: string, reply: (data: string) => void) => Promise<void>;
  failed: (error: unknown) => void;
}): { again(): void; reopen(): void; end(): void } {
  /** Ends the connection there is, or the attempt at one. */
  let drop: (() => void) | undefined;
  let isEnded = false;
  const connect = () => {
    if (drop || isEnded) return;
    const from = clock.now().getTime();
    let [isOpen, isAlive, hasLasted] = [false, false, false];
    let socket: WebSocket | undefined;
    let cancel = () => {};
    const leave = () => {
      if (drop !== leave) return false;
      drop = undefined;
      cancel();
      socket?.close();
      return true;
    };
    drop = leave;
    const lost = (error: unknown = new NoConnection("There is no connection to the server.")) => {
      if (!leave()) return;
      if (!isOpen) failed(error);
      retry.ended(true, hasLasted ? clock.now().getTime() : from);
    };
    const watch = () => {
      cancel = clock.after(ASKS, () => {
        if (!isAlive) return lost();
        isAlive = false;
        socket?.send(PING);
        watch();
      });
    };
    watch();
    open().then((made) => {
      socket = made;
      if (drop !== leave) return made.close();
      made.addEventListener("open", () => {
        [isOpen, isAlive] = [true, true];
        changed();
      });
      made.addEventListener("message", ({ data }) => {
        if (drop !== leave) return;
        if (searched && typeof data === "string" && data.startsWith("{")) {
          void searched(data, (answer) => {
            if (drop === leave) made.send(answer);
          }).catch(() => {});
          return;
        }
        if (data !== PONG) return changed();
        isAlive = true;
        // Only one that lasted counts as made. One that ends at once is tried less and less.
        hasLasted = true;
        retry.ended(false, from);
      });
      for (const end of ["close", "error"] as const) made.addEventListener(end, () => lost());
    }, lost);
  };
  const retry = new Retry(clock, connect);
  connect();
  return {
    again: connect,
    reopen() {
      drop?.();
      connect();
    },
    end() {
      isEnded = true;
      retry.stop();
      drop?.();
    },
  };
}

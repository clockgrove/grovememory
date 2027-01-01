import { createConnection } from "node:net";
import type { Duplex } from "node:stream";
import { socketPath } from "./rerank-config.ts";

export const scoringDeadline = 1500;
export const loadingDeadline = 6000;
export const maxRequest = 1024 * 1024;

export async function scoreTexts(
  query: string,
  texts: string[],
  connect: () => Duplex = () => createConnection({ path: socketPath }),
) {
  const start = performance.now();
  if (!texts.length) return [];
  const request = JSON.stringify({ query, texts });
  if (Buffer.byteLength(request) > maxRequest) return;
  return new Promise<number[] | undefined>((resolve) => {
    const socket = connect();
    let deadline = scoringDeadline;
    const elapsed = () => performance.now() - start;
    const schedule = () => setTimeout(() => finish(), Math.ceil(deadline - elapsed()));
    let timer = schedule();
    function finish(scores?: number[]) {
      clearTimeout(timer);
      socket.destroy();
      resolve(elapsed() < deadline ? scores : undefined);
    }
    let reply = "";
    socket.on("error", () => finish());
    socket.on("close", () => finish());
    socket.on("data", (chunk) => {
      if (!reply && chunk.toString().startsWith("\n")) {
        if (elapsed() >= deadline) return finish();
        deadline = loadingDeadline;
        clearTimeout(timer);
        timer = schedule();
      }
      reply += chunk;
      if (reply.length > 8192) finish();
    });
    socket.on("end", () => {
      try {
        const scores = JSON.parse(reply);
        if (
          Array.isArray(scores) &&
          scores.length === texts.length &&
          scores.every(Number.isFinite)
        )
          return finish(scores);
      } catch {
        // A disconnected or incompatible service leaves the ordinary results intact.
      }
      finish();
    });
    socket.end(request);
  }).catch(() => undefined);
}

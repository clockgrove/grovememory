import { once } from "node:events";
import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Duplex } from "node:stream";
import { dirname } from "node:path";
import { maxRequest, scoringDeadline } from "./rerank-client.ts";
import { recordTiming, rerankPool, socketPath } from "./rerank-config.ts";

interface Model {
  score(query: string, texts: string[]): Promise<number[]>;
  dispose(): Promise<void>;
}

export function scoringService(
  load: () => Promise<Model> = async () => (await import("./rerank.ts")).loadModel(),
  enabled: () => boolean = () => !!rerankPool(),
  timing = recordTiming,
) {
  let model: Model | undefined;
  let idle: NodeJS.Timeout | undefined;
  let stopped = false;
  let pending = Promise.resolve();
  async function release() {
    const previous = model;
    model = undefined;
    await previous?.dispose().catch(() => {});
  }
  function accept(socket: Duplex) {
    socket.on("error", () => socket.destroy());
    const chunks: Buffer[] = [];
    let size = 0;
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxRequest) return socket.destroy();
      chunks.push(chunk);
    });
    socket.on("end", () => {
      const start = performance.now();
      pending = pending
        .then(async () => {
          if (
            stopped ||
            socket.destroyed ||
            performance.now() - start >= scoringDeadline ||
            !enabled()
          )
            return socket.end();
          const { query, texts } = JSON.parse(Buffer.concat(chunks).toString());
          if (
            typeof query !== "string" ||
            !Array.isArray(texts) ||
            !texts.length ||
            texts.length > 200 ||
            !texts.every((text) => typeof text === "string" && text.length <= 1200)
          )
            return socket.end();
          clearTimeout(idle);
          try {
            model ??= await load();
            const scores = await model.score(query, texts);
            socket.end(JSON.stringify(scores));
            await timing(performance.now() - start).catch(() => {});
          } catch (error) {
            // A failed device session can stay on CPU until replaced.
            await release();
            throw error;
          }
          idle = setTimeout(() => {
            pending = pending.then(release);
          }, 600_000);
        })
        .then(
          () => {},
          () => {
            socket.end();
          },
        );
    });
  }
  async function stop() {
    stopped = true;
    await pending;
    clearTimeout(idle);
    await release();
  }
  return { accept, stop };
}

export async function serveScores(path = socketPath, service = scoringService()) {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  // The feeder holds its exclusive lock. A forced stop can leave a stale socket.
  await rm(path, { force: true });

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.setTimeout(5000, () => socket.destroy());
    service.accept(socket);
  });
  server.maxConnections = 16;
  server.listen({ path });
  await once(server, "listening");
  try {
    await chmod(path, 0o600);
  } catch (error) {
    server.close();
    throw error;
  }
  return async () => {
    server.close();
    await service.stop();
  };
}

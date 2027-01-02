import { parentPort, Worker, workerData } from "node:worker_threads";
import { once } from "node:events";
import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Duplex } from "node:stream";
import { dirname } from "node:path";
import { loadingDeadline, maxRequest, scoringDeadline } from "./rerank-client.ts";
import { recordTiming, rerankPool, socketPath } from "./rerank-config.ts";
import { scoringWorker } from "./rerank-worker.ts";

interface Model {
  score(query: string, texts: string[]): Promise<number[]>;
  dispose(): Promise<void>;
}

// Shared only by the feeder and its listener. A complete request takes
// precedence over starting another excerpt, even while queued behind a score.
export function scorePriority(count = new Int32Array(new SharedArrayBuffer(4))) {
  return {
    count,
    async beforeExtract() {
      const until = performance.now() + loadingDeadline;
      for (;;) {
        const busy = Atomics.load(count, 0);
        const left = until - performance.now();
        if (!busy || left <= 0) return;
        await Atomics.waitAsync(count, 0, busy, left).value;
      }
    },
    clear() {
      Atomics.store(count, 0, 0);
      Atomics.notify(count, 0);
    },
  };
}

export function scoringService(
  source: (() => Promise<Model>) | ReturnType<typeof scoringWorker> = scoringWorker(),
  enabled: () => boolean = () => !!rerankPool(),
  timing = recordTiming,
  priority?: ReturnType<typeof scorePriority>,
) {
  const load = typeof source === "function" ? source : source.load;
  let model: Model | undefined;
  let idle: NodeJS.Timeout | undefined;
  let stopped = false;
  let failedLoads = 0;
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
      if (priority) {
        const { count } = priority;
        Atomics.add(count, 0, 1);
        const finished = () => {
          socket.off("finish", finished);
          socket.off("close", finished);
          if (Atomics.sub(count, 0, 1) === 1) Atomics.notify(count, 0);
        };
        socket.once("finish", finished);
        socket.once("close", finished);
      }
      const start = performance.now();
      const failures = failedLoads;
      const deadline = model ? scoringDeadline : loadingDeadline;
      // Signal a cold request before queuing it. Leading whitespace keeps the reply valid JSON.
      if (!model) socket.write("\n");
      pending = pending
        .then(async () => {
          if (
            stopped ||
            socket.destroyed ||
            failures !== failedLoads ||
            performance.now() - start >= deadline ||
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
            if (!stopped && !socket.destroyed && performance.now() - start < deadline) {
              const scores = await model.score(query, texts);
              socket.end(JSON.stringify(scores));
              await timing(performance.now() - start).catch(() => {});
            } else socket.end();
          } catch {
            socket.end();
            // Other requests already waiting for this load must see the same failure.
            if (!model) failedLoads++;
            // A failed device session can stay on CPU until replaced.
            return release();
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
    if (typeof source !== "function") await source.stop();
  }
  return { accept, stop };
}

// The history writer can spend a whole batch in synchronous SQLite work. Keep
// socket acceptance and replies independent of both that work and model loading.
export async function serveScores(
  path = socketPath,
  service?: ReturnType<typeof scoringService>,
  priority?: ReturnType<typeof scorePriority>,
) {
  if (service) return listen(path, service);
  const worker = new Worker(import.meta.filename, { workerData: { path, count: priority?.count } });
  const ready = Promise.withResolvers<void>();
  const closed = new Promise<void>((resolve) => {
    worker.once("exit", () => {
      priority?.clear();
      ready.reject(new Error("Scoring listener stopped."));
      resolve();
    });
  });
  worker.once("error", ready.reject);
  worker.once("message", ready.resolve);
  await ready.promise;
  return async () => {
    worker.postMessage("stop");
    await closed;
  };
}

if (import.meta.main && parentPort) {
  const stop = await listen(
    workerData.path,
    scoringService(
      undefined,
      undefined,
      undefined,
      workerData.count ? scorePriority(workerData.count) : undefined,
    ),
  );
  parentPort.once("message", stop);
  parentPort.postMessage("ready");
}

async function listen(path: string, service: ReturnType<typeof scoringService>) {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  // The feeder holds its exclusive lock. A forced stop can leave a stale socket.
  await rm(path, { force: true });

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    socket.setTimeout(5000, () => socket.destroy());
    socket.once("end", () => socket.setTimeout(loadingDeadline));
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

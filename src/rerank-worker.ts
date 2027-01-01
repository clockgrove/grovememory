import { parentPort, Worker, type WorkerOptions } from "node:worker_threads";

// Native session creation and inference can each block the thread that calls them.
if (import.meta.main && parentPort) {
  const port = parentPort;
  const { loadModel } = await import("./rerank.ts");
  let model: Awaited<ReturnType<typeof loadModel>> | undefined;
  port.on("message", async (request) => {
    if (request === "dispose") {
      await model?.dispose();
      model = undefined;
      port.postMessage([]);
      return;
    }
    try {
      if (request === "load") {
        model = await loadModel();
        port.postMessage([]);
      } else {
        port.postMessage(await model!.score(request.query, request.texts));
      }
    } catch {
      port.postMessage(null);
    }
  });
}

// The service serializes requests, so only one reply can be outstanding.
function start(options?: WorkerOptions) {
  const worker = new Worker(import.meta.filename, options);
  let pending: PromiseWithResolvers<number[]>;
  let stopped = false;
  function failed() {
    stopped = true;
    pending?.reject(new Error("Scoring worker stopped."));
  }
  worker.on("error", failed);
  worker.once("exit", failed);
  worker.on("message", (reply) => {
    if (reply === null) pending.reject(new Error("Scoring failed."));
    else pending.resolve(reply);
  });
  async function send(request: "load" | "dispose" | { query: string; texts: string[] }) {
    if (stopped) throw new Error("Scoring worker stopped.");
    pending = Promise.withResolvers<number[]>();
    worker.postMessage(request);
    return pending.promise;
  }
  return {
    get stopped() {
      return stopped;
    },
    send,
    stop: () => worker.terminate(),
  };
}

// Keep the SDK imports and CUDA probe cached when the idle model is freed.
export function scoringWorker(options?: WorkerOptions) {
  let worker: ReturnType<typeof start> | undefined;
  return {
    async load() {
      if (!worker || worker.stopped) worker = start(options);
      const { send } = worker;
      try {
        await send("load");
      } catch (error) {
        // GroveIndex also caches a failed CUDA probe for the life of the worker.
        await worker.stop();
        worker = undefined;
        throw error;
      }
      return {
        score: (query: string, texts: string[]) => send({ query, texts }),
        async dispose() {
          await send("dispose");
        },
      };
    },
    async stop() {
      await worker?.stop();
    },
  };
}

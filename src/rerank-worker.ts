import { parentPort, Worker, type WorkerOptions } from "node:worker_threads";

// Native session creation and inference can each block the thread that calls them.
if (import.meta.main && parentPort) {
  const port = parentPort;
  const { loadModel } = await import("./rerank.ts");
  const model = await loadModel();
  port.on("message", async (request) => {
    if (!request) {
      await model.dispose();
      port.close();
      return;
    }
    try {
      port.postMessage(await model.score(request.query, request.texts));
    } catch {
      port.postMessage(null);
    }
  });
  port.postMessage([]); // Ready, before the first score request.
}

// The service serializes requests, so only one reply can be outstanding.
export async function loadInWorker(options?: WorkerOptions) {
  const worker = new Worker(new URL(import.meta.url), options);
  let pending = Promise.withResolvers<number[]>();
  let stopped = false;
  function failed() {
    stopped = true;
    pending.reject(new Error("Scoring worker stopped."));
  }
  worker.on("error", failed);
  const exited = new Promise<void>((resolve) => {
    worker.once("exit", () => {
      failed();
      resolve();
    });
  });
  worker.on("message", (reply) => {
    if (reply === null) pending.reject(new Error("Scoring failed."));
    else pending.resolve(reply);
  });
  await pending.promise;
  return {
    async score(query: string, texts: string[]) {
      if (stopped) throw new Error("Scoring worker stopped.");
      pending = Promise.withResolvers<number[]>();
      worker.postMessage({ query, texts });
      return pending.promise;
    },
    async dispose() {
      if (!stopped) worker.postMessage(null);
      await exited;
    },
  };
}

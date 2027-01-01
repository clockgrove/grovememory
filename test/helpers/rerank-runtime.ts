import os from "node:os";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { workerData } from "node:worker_threads";

const state: Int32Array = workerData;
Atomics.add(state, 5, 1);

// os.homedir reads the process environment, not the worker’s copy.
os.homedir = () => process.env.HOME!;
syncBuiltinESMExports();
// Stand in for the native SDK only. The worker runs the real model wrapper.
registerHooks({
  resolve(name, context, next) {
    if (name === "@clockgrove/groveindex" && context.parentURL?.endsWith("/rerank-model.ts"))
      return { shortCircuit: true, url: import.meta.url };
    return next(name, context);
  },
});

export const GTE_RERANKER_MANIFEST = {};
export function installCuda() {}
export function probeCuda() {}
export function setupModel() {}

// GroveIndex caches the device probe, including an unavailable result, per worker.
let provider: string | undefined;
export async function loadReranker() {
  const attempt = Atomics.add(state, 0, 1);
  provider ??= attempt === 0 && state[4] ? "cpu" : "coreml";
  Atomics.notify(state, 0);
  if (Atomics.wait(state, 1, 0, 5000) === "timed-out") throw new Error("Load never released");
  return Object.assign(
    async (query: string, texts: string[]) => {
      Atomics.add(state, 2, 1);
      return texts.map((text) => Number(text === query));
    },
    {
      provider,
      async dispose() {
        Atomics.add(state, 3, 1);
      },
    },
  );
}

import { mkdir } from "node:fs/promises";
import {
  GTE_RERANKER_MANIFEST,
  installCuda,
  loadReranker,
  probeCuda,
  setupModel,
} from "@clockgrove/groveindex";
import { configure, modelsDir, type Pool } from "./rerank-config.ts";

type Provider = "coreml" | "cuda";

export async function loadModel(provider: Provider) {
  const model = await loadReranker(modelsDir, GTE_RERANKER_MANIFEST, { maxTextTokens: 256 });
  return {
    async score(query: string, texts: string[]) {
      const scores = await model(query, texts);
      if (model.provider !== provider) throw new Error("The graphics card is unavailable.");
      return scores;
    },
    dispose: () => model.dispose(),
  };
}

export async function trial(
  score: (query: string, texts: string[]) => Promise<number[]>,
  now = () => performance.now(),
): Promise<Pool | undefined> {
  const query = "How do we prepare the blue glaze for the second firing?";
  const texts = Array.from({ length: 138 }, (_, i) =>
    ("Batch " + i + " mixes two measures of ash with a spoonful of water. ")
      .repeat(24)
      .slice(0, 1200),
  );
  await score(query, texts.slice(0, 10));
  // Include the distinct final replies seen alongside each pool in the search trials.
  for (const [pool, count] of [
    [100, 138],
    [60, 75],
    [30, 45],
  ] as const) {
    const start = now();
    const scores = await score(query, texts.slice(0, count));
    const elapsed = now() - start;
    if (scores.length !== count || !scores.every(Number.isFinite))
      throw new Error("Invalid trial scores.");
    if (elapsed <= 1000) return pool;
  }
}

export async function install(
  provider: Provider,
  sdk = { installCuda, probeCuda, setupModel, loadModel },
) {
  await mkdir(modelsDir, { recursive: true, mode: 0o700 });
  if (provider === "cuda") {
    await sdk.installCuda({ modelsDir, onProgress: console.log });
    const result = await sdk.probeCuda(modelsDir);
    if (!result.available) throw new Error(result.reason);
  }
  await sdk.setupModel({ modelsDir, manifest: GTE_RERANKER_MANIFEST });
  const model = await sdk.loadModel(provider);
  try {
    const pool = await trial(model.score);
    await configure(pool ? { provider, pool } : { pool: null });
    console.log(
      pool
        ? "Better ordering on (" + provider + ", " + pool + " candidates)."
        : "The card is too slow for a one-second search. Better ordering is off.",
    );
  } finally {
    await model.dispose();
  }
}

if (import.meta.main) {
  try {
    await install(process.argv[2] === "cuda" ? "cuda" : "coreml");
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

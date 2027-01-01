import { mkdir, readdir } from "node:fs/promises";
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
  if (model.provider !== provider) {
    await model.dispose();
    throw new Error("The graphics card is unavailable.");
  }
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
  const texts = Array.from({ length: 200 }, (_, i) =>
    ("Batch " + i + " mixes two measures of ash with a spoonful of water. ")
      .repeat(24)
      .slice(0, 1200),
  );
  await score(query, texts.slice(0, 10));
  // Each candidate can have its own distinct final reply.
  for (const pool of [100, 60, 30] as const) {
    const count = pool * 2;
    const start = now();
    const scores = await score(query, texts.slice(0, count));
    const elapsed = now() - start;
    if (scores.length !== count || !scores.every(Number.isFinite))
      throw new Error("Invalid trial scores.");
    if (elapsed <= 1000) return pool;
  }
}

async function install(provider: Provider) {
  await mkdir(modelsDir, { recursive: true, mode: 0o700 });
  if (provider === "cuda") {
    await installCuda({ modelsDir, media: false, onProgress: console.log });
    const result = await probeCuda(modelsDir);
    if (!result.available) throw new Error(result.reason);
  }
  await setupModel({ modelsDir, manifest: GTE_RERANKER_MANIFEST });
  const model = await loadModel(provider);
  try {
    const pool = await trial(model.score);
    const files = (await readdir(modelsDir, { recursive: true })).filter(
      (file) => file !== "last-ms",
    );
    await configure(pool ? { provider, pool, files } : { pool: null });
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

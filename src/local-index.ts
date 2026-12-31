/** Search over every decision, message and note, with GroveIndex in this process. */
import { isAbsolute, join } from "node:path";
import {
  defaultStateDir,
  type LocalIndexOptions,
  loadReranker,
  loadTextModel,
  modelIsInstalled,
  openIndex,
  RERANKER_MANIFEST,
  setupModel,
  TEXT_MANIFEST,
} from "@clockgrove/groveindex";
import {
  digest,
  FIELDS,
  hitsFrom,
  indexedTexts,
  searchHits,
  textOf,
  putTexts,
  toDocument,
} from "./hits.ts";
import type { LocalSearch } from "./search.ts";
import { privateWrites } from "./storage.ts";

type Models = Pick<LocalIndexOptions, "embedder" | "reranker">;

// Where `gidx setup` puts them, so that one download serves both.
export function searchModelsDir() {
  return process.env.GROVEINDEX_MODELS ?? join(defaultStateDir(), "models");
}

export async function searchModels(install: boolean) {
  const modelsDir = searchModelsDir();
  for (const manifest of [TEXT_MANIFEST, RERANKER_MANIFEST])
    if (install) await setupModel({ modelsDir, manifest });
    else if (!(await modelIsInstalled(modelsDir, manifest))) return undefined;
  return modelsDir;
}

async function localModels(): Promise<Models> {
  const modelsDir = (await searchModels(true))!;
  return { embedder: await loadTextModel(modelsDir), reranker: await loadReranker(modelsDir) };
}

/** The index in the folder GROVEMEMORY_INDEX_DIR names, apart from the record's. */
export async function openSearch(
  env: NodeJS.ProcessEnv = process.env,
  models?: Models,
): Promise<LocalSearch> {
  const dir = env.GROVEMEMORY_INDEX_DIR;
  if (!dir || !isAbsolute(dir))
    throw new Error("Set GROVEMEMORY_INDEX_DIR to the full path of the search index's folder.");
  privateWrites();
  const index = await openIndex({
    backend: "local",
    dir,
    fields: FIELDS,
    ...(models ?? (await localModels())),
  });
  const indexed = await indexedTexts(index);

  const dropOthers = async (found: ReadonlyMap<string, unknown>) => {
    const gone = [...indexed.keys()].filter((id) => !found.has(id));
    if (gone.length) await index.remove(gone);
    for (const id of gone) indexed.delete(id);
  };

  let updated = Promise.resolve();
  return {
    async erase(items) {
      // After a search that is bringing the index up to date, which may still have what goes.
      const drop = () => dropOthers(hitsFrom(items));
      await (updated = updated.then(drop, drop));
      return (await index.finishRemoval({ now: true })).complete;
    },
    async search(items, words, { scores, onceMessages, limit = 20, keep = () => true } = {}) {
      const found = hitsFrom(items);
      // One search after another brings the index up to date, so that none does it twice.
      const update = async () => {
        await dropOthers(found);
        const texts = new Map([...found].map(([id, hit]) => [id, textOf(hit)]));
        const changed = [...found].filter(([id]) => indexed.get(id) !== digest(texts.get(id)));
        // One text that the index refuses leaves the others to be found.
        await putTexts(index, changed, toDocument);
        for (const [id] of changed) indexed.set(id, digest(texts.get(id)));
      };
      await (updated = updated.then(update, update));

      // Chosen from the items on every search: another process may have put more in the index.
      const kept = new Map([...found].filter(([id]) => keep(id) || onceMessages?.has(id)));
      return searchHits(index, words, kept, onceMessages, scores, limit);
    },
    close: async () => index.close(),
  };
}

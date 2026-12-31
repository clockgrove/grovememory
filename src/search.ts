import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Hit } from "./hits.ts";
import type { Item } from "./items.ts";
import { packed, release } from "./parts.ts";

export interface MemorySearch {
  /**
   * The best matches for the words among `items`, best first. Items it has not seen are indexed
   * first. It ranks, so it can miss, and it can return what hardly matches. Only items whose id
   * `keep` accepts fill `limit`, which defaults to 20. The tool also lets one-time messages
   * identified by `keep` compete for first place outside that limit.
   */
  search(
    items: readonly Item[],
    words: string,
    options?: {
      onceMessages?: ReadonlySet<string>;
      scores?: boolean;
      limit?: number;
      keep?: (id: string) => boolean;
    },
  ): Promise<Hit[]>;
  close(): Promise<void>;
}
/** The index on this machine. */
export interface LocalSearch extends MemorySearch {
  /** Deletes what is not of these items, and every copy of it. False when a copy is left. */
  erase(items: readonly Item[]): Promise<boolean>;
}

type Index = typeof import("./local-index.ts");
function local(): Promise<Index> {
  return packed
    ? import(pathToFileURL(join(release("decisions"), "dist/src/local-index.js")).href)
    : import("./local-index.ts");
}

export const searchModels: Index["searchModels"] = async (install) =>
  (await local()).searchModels(install);

export const openSearch: Index["openSearch"] = async (...args) =>
  (await local()).openSearch(...args);

/**
 * Serves the memory tools over stdio: `GROVEMEMORY_DIR=<folder> node src/stdio.ts`. With
 * GROVEMEMORY_INDEX_DIR set as well, search_memory works. GROVEMEMORY_ARBITER is the
 * name decision records show for the person. With GROVEMEMORY_BRIEF_DIR set, what_holds gives briefs.
 * GROVEMEMORY_PROJECT is the project whose view a call gets when it names none. With
 * GROVEMEMORY_USAGE_DIR set, what was given is counted, for the session the agent names.
 */
import { shellSession as session } from "./agents.ts";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { timeZoneOf } from "./days.ts";
import { isOff, switches } from "./connect.ts";
import { openBriefs } from "./brief.ts";
import { createServer, type Search } from "./mcp.ts";
import { openProjects, openRecord } from "./open.ts";
import { type MemorySearch, openSearch } from "./search.ts";
import { passWords } from "./search-words.ts";
import { openUsage } from "./open-usage.ts";

/** Opened by the first search, so the other tools never wait for the models or hold them. */
let opening: Promise<MemorySearch> | undefined;
const search: Search = {
  async search(items, words, options) {
    opening ??= openSearch().catch((error) => {
      opening = undefined; // the next search tries again
      throw error;
    });
    return (await opening).search(items, words, options);
  },
};

const { GROVEMEMORY_INDEX_DIR, GROVEMEMORY_ARBITER, GROVEMEMORY_PROJECT } = process.env;
const { GROVEMEMORY_CONFIG_DIR: settings } = process.env;
const usage = openUsage("server");
const isOn = async () =>
  !settings ||
  (!(await isOff(settings)) && (!session || (await switches(settings)).allows(session)));
await createServer({
  timeZone: () => timeZoneOf(),
  record: openRecord(process.env, undefined, usage?.refused),
  search: GROVEMEMORY_INDEX_DIR ? search : undefined,
  arbiter: GROVEMEMORY_ARBITER,
  briefs: openBriefs(),
  own: GROVEMEMORY_PROJECT || undefined,
  usage,
  session,
  isOn,
  saveWords: passWords,
  savedProject: await openProjects(process.env),
}).connect(new StdioServerTransport());
if (usage && (await isOn())) await usage.add({ kind: "health" });

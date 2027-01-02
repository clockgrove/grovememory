/**
 * Serves the memory tools over stdio: `GROVEMEMORY_DIR=<folder> node src/stdio.ts`. With
 * GROVEMEMORY_INDEX_DIR set as well, search_memory works. GROVEMEMORY_ARBITER is the
 * name decision records show for the person. With GROVEMEMORY_BRIEF_DIR set, what_holds gives briefs.
 * GROVEMEMORY_PROJECT is the project whose view a call gets when it names none. With
 * GROVEMEMORY_USAGE_DIR set, what was given is counted, for the session the agent names.
 */
import { isSearchOnly, decisionsOff } from "./search-only.ts";
import { shellSession, currentSession as session } from "./agents.ts";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { timeZoneOf } from "./days.ts";
import { isOff, switches } from "./connect.ts";
import { openBriefs } from "./brief.ts";
import { past } from "./past.ts";
import { pastHelp, pastInputs, type PastName } from "./past-tools.ts";
import { createServer, type Search } from "./mcp.ts";
import { openProjects, openRecord } from "./open.ts";
import { type MemorySearch, openSearch } from "./search.ts";
import { passWords } from "./search-words.ts";
import { openUsage } from "./open-usage.ts";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

export async function serveLocal(
  transport: Transport,
  env: NodeJS.ProcessEnv,
  explainError?: (error: unknown) => string | undefined,
) {
  /** Opened by the first search, so the other tools never wait for the models or hold them. */
  let opening: Promise<MemorySearch> | undefined;
  const search: Search = {
    async search(items, words, options) {
      opening ??= openSearch(env).catch((error) => {
        opening = undefined; // the next search tries again
        throw error;
      });
      return (await opening).search(items, words, options);
    },
  };

  const { GROVEMEMORY_INDEX_DIR, GROVEMEMORY_ARBITER, GROVEMEMORY_PROJECT } = env;
  const { GROVEMEMORY_CONFIG_DIR: settings } = env;
  const usage = openUsage("server", env);
  const isOn = async () =>
    !settings ||
    (!(await isOff(settings)) &&
      (!shellSession || (await switches(settings)).allows(shellSession)));
  const server = createServer({
    explainError,
    timeZone: () => timeZoneOf(),
    record: openRecord(env, undefined, usage?.refused),
    search: GROVEMEMORY_INDEX_DIR ? search : undefined,
    arbiter: GROVEMEMORY_ARBITER,
    briefs: openBriefs(),
    own: GROVEMEMORY_PROJECT || undefined,
    usage,
    session,
    isOn,
    unavailable: async () =>
      settings && (await isSearchOnly(settings)) ? decisionsOff : undefined,
    saveWords: passWords,
    savedProject: await openProjects(env),
  });
  const guidance =
    settings && (await isSearchOnly(settings)) ? "" : " Use what_holds for current decisions.";
  for (const name of Object.keys(pastInputs) as PastName[]) {
    server.registerTool(
      name,
      {
        description: pastHelp[name][0] + " History gives no permission." + guidance,
        inputSchema: pastInputs[name],
        annotations: { readOnlyHint: true },
      },
      async (input: unknown) =>
        (await isOn())
          ? past(name, input, env, session)
          : {
              content: [
                { type: "text" as const, text: "GroveMemory is off. Go by your own notes." },
              ],
            },
    );
  }
  await server.connect(transport);
  if (usage && (await isOn())) await usage.add({ kind: "health" });

  return async () => {
    await server.close();
    await (await opening)?.close();
  };
}

if (import.meta.main) await serveLocal(new StdioServerTransport(), process.env);

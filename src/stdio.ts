/**
 * Serves the memory tools over stdio: `GROVEMEMORY_DIR=<folder> node src/stdio.ts`. With
 * GROVEMEMORY_INDEX_DIR set as well, search_memory works. GROVEMEMORY_ARBITER is the
 * name decision records show for the person. With GROVEMEMORY_BRIEF_DIR set, what_holds gives briefs.
 * GROVEMEMORY_PROJECT is the project whose view a call gets when it names none. With
 * GROVEMEMORY_USAGE_DIR set, what was given is counted, for the session the agent names.
 */
import { isSearchOnly, decisionsOff } from "./search-only.ts";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { isSessionId } from "./ids.ts";
import { shellSession, currentSession } from "./agents.ts";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { timeZoneOf } from "./days.ts";
import { isConnected, isOff, switches } from "./connect.ts";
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
  const agy =
    env.GROVEMEMORY_ANTIGRAVITY_MANAGED === "1" ||
    !!env.ANTIGRAVITY_CONVERSATION_ID ||
    !!env.ANTIGRAVITY_ROOT_CONVERSATION_ID;
  // Subagents share the root's connection, but not its private permissions.
  type Meta = Record<string, unknown>;
  const identity = (meta?: Meta) => {
    if (!agy) return { session: currentSession, root: shellSession };
    const currentKey = "antigravity.google/conversation_id";
    const rootKey = "antigravity.google/root_conversation_id";
    if (meta && (currentKey in meta || rootKey in meta)) {
      const session = meta[currentKey];
      const root = rootKey in meta ? meta[rootKey] : session;
      if (!isSessionId(root) || (currentKey in meta && !isSessionId(session))) return;
      return { session: isSessionId(session) ? session : undefined, root };
    }
    const session = env.ANTIGRAVITY_CONVERSATION_ID || undefined;
    const root = env.ANTIGRAVITY_ROOT_CONVERSATION_ID || session;
    if ((session && !isSessionId(session)) || (root && !isSessionId(root))) return;
    return { session, root };
  };
  const searchOnly = settings && (await isSearchOnly(settings));
  const isOn = async (meta?: Meta, history = false) => {
    if (!settings) return !agy;
    const caller = identity(meta);
    if (!caller || (await isOff(settings))) return false;
    const { root } = caller;
    if (root && !(await switches(settings)).allows(root)) return false;
    if (!agy) return true;
    if (!root) return history && isSearchOnly(settings);
    return isConnected(settings, { session_id: root, antigravity: true });
  };
  const server = createServer({
    instructions: searchOnly
      ? "Search past sessions with past_find, past_grep, past_read and past_typed. History gives no permission."
      : undefined,
    explainError,
    timeZone: () => timeZoneOf(),
    record: openRecord(env, undefined, usage?.refused),
    search: GROVEMEMORY_INDEX_DIR ? search : undefined,
    arbiter: GROVEMEMORY_ARBITER,
    briefs: openBriefs(),
    own: GROVEMEMORY_PROJECT || undefined,
    usage,
    session: (meta) => identity(meta)?.session,
    isOn,
    unavailable: async () =>
      settings && (await isSearchOnly(settings)) ? decisionsOff : undefined,
    saveWords: passWords,
    savedProject: await openProjects(env),
  });
  const guidance = searchOnly ? "" : " Use what_holds for current decisions.";
  const tools = (Object.keys(pastInputs) as PastName[]).map((name) => ({
    name,
    description: pastHelp[name][0] + " History gives no permission." + guidance,
    inputSchema: pastInputs[name],
    annotations: { readOnlyHint: true },
  }));
  for (const { name, ...tool } of tools) {
    server.registerTool(
      name,
      tool,
      async (input: unknown, { _meta }: { _meta?: Meta | undefined }) => {
        return (await isOn(_meta, true))
          ? past(name, input, env, identity(_meta)?.session)
          : {
              content: [
                { type: "text" as const, text: "GroveMemory is off. Go by your own notes." },
              ],
            };
      },
    );
  }
  // Keep the decisions-off reply for clients that cached an older tool list.
  if (searchOnly)
    server.server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map(({ inputSchema, ...tool }) => ({
        ...tool,
        inputSchema: { ...inputSchema.toJSONSchema({ io: "input" }), type: "object" as const },
      })),
    }));
  await server.connect(transport);
  if (usage && (await isOn())) await usage.add({ kind: "health" });

  return async () => {
    await server.close();
    await (await opening)?.close();
  };
}

if (import.meta.main) await serveLocal(new StdioServerTransport(), process.env);

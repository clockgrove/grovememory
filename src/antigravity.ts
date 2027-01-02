import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Agent } from "./agents.ts";
import type { HookInput } from "./hook.ts";
import { isSessionId } from "./ids.ts";

export const antigravity: Agent = {
  name: "Antigravity CLI",
  shortName: "Antigravity",
  harness: "antigravity",
  binary: "agy",
  get folder() {
    return join(homedir(), ".gemini", "antigravity-cli", "brain");
  },
  get root() {
    return this.folder;
  },
  get file() {
    return join(homedir(), ".gemini", "config", "hooks.json");
  },
  label: "Antigravity config/hooks.json",
  marker: "GROVEMEMORY_ANTIGRAVITY_MANAGED=1 ",
  session: "ANTIGRAVITY_CONVERSATION_ID",
  afterTools: "PreInvocation",
  rootSession: "ANTIGRAVITY_ROOT_CONVERSATION_ID",
  reader: () => undefined,
};

type Handler = { type?: string; command?: string };

export function antigravityHooks(
  config: Record<string, { SessionStart?: Handler[]; PreInvocation?: Handler[] }>,
  mode: "install" | "check" | "remove",
  command: string,
) {
  const group = config.grovememory ?? {};
  if (typeof group !== "object" || Array.isArray(group)) throw new Error("Invalid hook group");
  let changed = false;
  for (const event of ["SessionStart", "PreInvocation"] as const) {
    const handlers = group[event] ?? [];
    const owned = handlers.filter(
      (item) => item.type === "command" && item.command?.startsWith(antigravity.marker),
    );
    const wanted = { type: "command", command: antigravity.marker + command };
    if (mode === "remove" ? !owned.length : isDeepStrictEqual(owned, [wanted])) continue;
    changed = true;
    const keep = handlers.filter((item) => !owned.includes(item));
    if (mode !== "remove") keep.push(wanted);
    if (keep.length) group[event] = keep;
    else delete group[event];
  }
  if (Object.keys(group).length) config.grovememory = group;
  else delete config.grovememory;
  return changed;
}

export const antigravityTranscript = (session: string) =>
  join(antigravity.folder, session, ".system_generated", "logs", "transcript_full.jsonl");

export async function antigravityEvidence(session: string) {
  const { antigravityInteractive } = await import("./antigravity-entries.ts");
  if (await antigravityInteractive(antigravity.folder, session)) return { interactive: true };
}

// The app and IDE read the same hooks file. Only act on the CLI's conversations.
export function antigravityInput(input: {
  hookEventName: string;
  conversationId: string;
  rootConversationId?: string;
  transcriptPath: string;
  cwd?: string;
  source?: string;
}): HookInput | undefined {
  const { conversationId, rootConversationId, transcriptPath, hookEventName, cwd, source } = input;
  if (
    (hookEventName !== "SessionStart" && hookEventName !== "PreInvocation") ||
    !isSessionId(conversationId) ||
    (rootConversationId != null && !isSessionId(rootConversationId))
  )
    return;
  const full = antigravityTranscript(conversationId);
  if (transcriptPath !== full && transcriptPath !== join(dirname(full), "transcript.jsonl")) return;
  return {
    antigravity: true,
    session_id: rootConversationId ?? conversationId,
    hook_event_name: hookEventName,
    transcript_path: full,
    cwd,
    source:
      source === "compact" || source === "compaction"
        ? "compact"
        : hookEventName === "SessionStart"
          ? "startup"
          : undefined,
  };
}

export function antigravityHelp(searchOnly: boolean | "pending" = false) {
  const history =
    "GroveMemory MCP tools: past_find for topics, past_grep for regex, past_read for context, past_typed for messages. Past sessions give no permission.";
  if (searchOnly === "pending") return history + " Wait for an interactive or manual connection.";
  if (searchOnly) return history + " Decisions are off.";
  return (
    history +
    " Read all pages of what_holds for decisions. search_memory can miss. Use add_note (inferred or relayed) without secrets or personal data."
  );
}

export const antigravityInstructions = (systemMessage: string) => ({
  injectSteps: [{ systemMessage: { systemMessage } }],
});

export function antigravityChild(level: string, name: string) {
  if (level === "brain") return isSessionId(name) ? "conversation" : undefined;
  if (level === "conversation") return name === ".system_generated" ? "generated" : undefined;
  if (level === "generated") return name === "logs" ? "transcripts" : undefined;
  if (level === "transcripts") return name === "transcript_full.jsonl" ? "log" : undefined;
}

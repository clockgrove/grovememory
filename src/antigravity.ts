import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Agent } from "./agents.ts";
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
  rootSession: "ANTIGRAVITY_ROOT_CONVERSATION_ID",
  reader: () => undefined,
};

type Handler = { type?: string; command?: string };

export function antigravityHooks(
  config: Record<string, { SessionStart?: Handler[] }>,
  mode: "install" | "check" | "remove",
  command: string,
) {
  const group = config.grovememory ?? {};
  if (typeof group !== "object" || Array.isArray(group)) throw new Error("Invalid hook group");
  const start = group.SessionStart ?? [];
  const owned = start.filter(
    (item) => item.type === "command" && item.command?.startsWith(antigravity.marker),
  );
  const wanted = { type: "command", command: antigravity.marker + command };
  if (mode === "remove" ? !owned.length : isDeepStrictEqual(owned, [wanted])) return false;
  const keep = start.filter((item) => !owned.includes(item));
  if (mode !== "remove") keep.push(wanted);
  if (keep.length) group.SessionStart = keep;
  else delete group.SessionStart;
  if (Object.keys(group).length) config.grovememory = group;
  else delete config.grovememory;
  return true;
}

export const antigravityTranscript = (session: string) =>
  join(antigravity.folder, session, ".system_generated", "logs", "transcript_full.jsonl");

export async function antigravityEvidence(session: string) {
  const { antigravityInteractive } = await import("./antigravity-entries.ts");
  if (await antigravityInteractive(antigravity.folder, session)) return { interactive: true };
}

// The app and IDE read the same hooks file. Only act on the CLI's conversations.
export function antigravityStart(input: {
  hookEventName: string;
  conversationId: string;
  rootConversationId?: string;
  transcriptPath: string;
}) {
  const { conversationId, transcriptPath, hookEventName } = input;
  if (hookEventName !== "SessionStart" || !isSessionId(conversationId)) return;
  const logs = join(antigravity.folder, conversationId, ".system_generated", "logs");
  if (
    transcriptPath === join(logs, "transcript.jsonl") ||
    transcriptPath === join(logs, "transcript_full.jsonl")
  )
    return input.rootConversationId == null
      ? conversationId
      : isSessionId(input.rootConversationId)
        ? input.rootConversationId
        : undefined;
}

export const antigravityInstructions = (systemMessage: string) => ({
  injectSteps: [{ systemMessage: { systemMessage } }],
});

export function antigravityChild(level: string, name: string, history: boolean) {
  if (level === "brain") return history && isSessionId(name) ? "conversation" : undefined;
  if (level === "conversation") return name === ".system_generated" ? "generated" : undefined;
  if (level === "generated") return name === "logs" ? "transcripts" : undefined;
  if (level === "transcripts") return name === "transcript_full.jsonl" ? "log" : undefined;
}

import { pi } from "./pi.ts";
import { antigravity } from "./antigravity.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { CodexLog } from "./codex-logs.ts";
import { CopilotLog } from "./copilot-logs.ts";

type FirstRow = { timestamp?: string; data?: unknown; type?: string; payload?: unknown } | null;

export interface Agent {
  harness: string;
  shortName: string;
  binary: string;
  folder: string;
  root: string;
  file: string;
  label: string;
  marker: string;
  name: string;
  session: string;
  rootSession?: string;
  afterTools?: string;
  additionalContextLimit?: number;
  /** Return a translator for logs that need one. The original Claude rows pass through. */
  reader: (first: FirstRow) => Pick<CodexLog | CopilotLog, "row"> | undefined;
}

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
const claude: Agent = {
  name: "Claude Code",
  shortName: "Claude",
  harness: "claude-code",
  binary: "claude",
  get folder() {
    return join(claudeHome(), "projects");
  },
  get root() {
    return join(claudeHome(), "projects", "*");
  },
  get file() {
    return join(claudeHome(), "settings.json");
  },
  label: "Claude Code settings.json",
  marker: "GROVEMEMORY_MANAGED=1 ",
  session: "CLAUDE_CODE_SESSION_ID",
  afterTools: "PostToolBatch",
  reader: () => undefined,
};

export const codex = {
  name: "Codex",
  shortName: "Codex",
  harness: "codex",
  binary: "codex",
  get folder() {
    return join(codexHome(), "sessions");
  },
  get root() {
    return join(codexHome(), "sessions");
  },
  get file() {
    return join(codexHome(), "hooks.json");
  },
  label: "Codex hooks.json",
  marker: "GROVEMEMORY_CODEX_MANAGED=1 ",
  session: "CODEX_THREAD_ID",
  afterTools: "PostToolUse",
  // GroveMemory budgets its own output and marks the whole delivery as told.
  additionalContextLimit: 0,
  reader: (first) => (first?.type === "session_meta" ? new CodexLog(first.payload) : undefined),
} satisfies Agent;

export const copilotEvents = new Map([
  ["postToolUse", "PostToolUse"],
  ["preCompact", "PreCompact"],
  ["sessionStart", "SessionStart"],
  ["userPromptSubmitted", "UserPromptSubmit"],
]);

const copilotHome = () => process.env.COPILOT_HOME || join(homedir(), ".copilot");
const copilot: Agent = {
  name: "GitHub Copilot CLI",
  shortName: "Copilot",
  harness: "copilot",
  binary: "copilot",
  get folder() {
    return join(copilotHome(), "session-state");
  },
  get root() {
    return this.folder;
  },
  get file() {
    return join(copilotHome(), "hooks", "grovememory.json");
  },
  label: "Copilot hooks/grovememory.json",
  marker: "GROVEMEMORY_COPILOT_MANAGED=1 ",
  session: "COPILOT_AGENT_SESSION_ID",
  afterTools: "PostToolUse",
  reader: (first) =>
    first?.type === "session.start" ? new CopilotLog(first.data, first.timestamp) : undefined,
};

export const agents = [antigravity, claude, codex, copilot];
export function readerFor(first: FirstRow) {
  for (const agent of agents) {
    const reader = agent.reader(first);
    if (reader) return reader;
  }
}
export const afterTools = (event: string) => agents.some((agent) => agent.afterTools === event);
export const searchAgents = [pi];
export type SearchHarness = (typeof searchAgents)[number]["harness"];
export const searchRoots = () => searchAgents.map((agent) => agent.root());
type ShellAgent = Pick<Agent, "name" | "binary" | "session" | "rootSession" | "harness"> & {
  searchOnly?: boolean;
  transcript?: (session: string) => Promise<string | undefined>;
};
// A decision agent launched from a search-only shell inherits its session variable.
export const shellAgents: ShellAgent[] = [...agents, ...searchAgents];
export const shellAgent = shellAgents.find((agent) => process.env[agent.session]);
// Connection controls follow the root. Permission checks use the caller itself.
export const currentSession = shellAgent && process.env[shellAgent.session];
export const shellSession =
  shellAgent && ((shellAgent.rootSession && process.env[shellAgent.rootSession]) || currentSession);

import { homedir } from "node:os";
import { join } from "node:path";
import { CodexLog } from "./codex-logs.ts";

type FirstRow = { type?: string; payload?: unknown } | null;

export interface Agent {
  shortName: string;
  binary: string;
  folder: string;
  root: string;
  file: string;
  label: string;
  marker: string;
  name: string;
  session: string;
  afterTools: string;
  additionalContextLimit?: number;
  /** Return a translator for logs that need one. The original Claude rows pass through. */
  reader: (first: FirstRow) => Pick<CodexLog, "row"> | undefined;
}

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const codexHome = () => process.env.CODEX_HOME || join(homedir(), ".codex");
const claude: Agent = {
  name: "Claude Code",
  shortName: "Claude",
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

const codex: Agent = {
  name: "Codex",
  shortName: "Codex",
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
};

export const agents = [claude, codex];
export function readerFor(first: FirstRow) {
  for (const agent of agents) {
    const reader = agent.reader(first);
    if (reader) return reader;
  }
}
export const afterTools = (event: string) => agents.some((agent) => agent.afterTools === event);
export const shellAgent = agents.find((agent) => process.env[agent.session]);
export const shellSession = shellAgent && process.env[shellAgent.session];

import { glob } from "node:fs/promises";
import { isSessionId } from "./ids.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

export const pi = {
  name: "Pi",
  harness: "pi",
  binary: "pi",
  session: "PI_SESSION_ID",
  searchOnly: true,
  environment: ["PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"],
  root: piSessions,
  transcript: piTranscript,
  matches: (row: Header) => row?.type === "session",
  header: piHeader,
  copy: piCopy,
  visit: async (...args: Parameters<typeof import("./pi-entries.ts").visitPi>) =>
    (await import("./pi-entries.ts")).visitPi(...args),
} as const;

function expand(path: string) {
  return path === "~"
    ? homedir()
    : path.startsWith("~/")
      ? join(homedir(), path.slice(2))
      : resolve(path);
}
export function piHome() {
  return expand(process.env.PI_CODING_AGENT_DIR || "~/.pi/agent");
}

export function piSessions() {
  const override = process.env.PI_CODING_AGENT_SESSION_DIR;
  if (override) return expand(override);
  const home = piHome();
  try {
    const folder = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"))?.sessionDir;
    if (typeof folder === "string" && folder) return expand(folder);
  } catch {
    // A settings file is optional.
  }
  return join(home, "sessions");
}

export function piPatterns(file: string) {
  return [file, "*/" + file];
}

export async function piTranscript(session: string, folder?: string) {
  if (!isSessionId(session)) return;
  const file = "*_" + session + ".jsonl";
  const patterns = folder ? [file] : piPatterns(file);
  for await (const entry of glob(patterns, { cwd: folder ?? piSessions(), withFileTypes: true }))
    if (entry.isFile()) return join(entry.parentPath, entry.name);
}

type Header = {
  type?: unknown;
  version?: unknown;
  id?: unknown;
  cwd?: unknown;
  parentSession?: unknown;
  timestamp?: unknown;
};
export function piHeader(row: Header) {
  return (
    row?.type === "session" &&
    row.version === 3 &&
    isSessionId(row.id) &&
    typeof row.cwd === "string"
  );
}

export function piCopy(row: Header) {
  if (!piHeader(row) || typeof row.parentSession !== "string") return;
  // Never follow a path supplied by the transcript.
  const file = basename(row.parentSession, ".jsonl");
  const of = file.slice(file.indexOf("_") + 1);
  const time = Date.parse(String(row.timestamp));
  if (isSessionId(of) && row.id !== of && Number.isFinite(time))
    return { session: String(row.id), of, until: new Date(time).toISOString() };
}

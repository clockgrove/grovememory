import { stat } from "node:fs/promises";
import { CodexLog, codexPrompt } from "./codex-logs.ts";
import { filesOf, lines } from "./logs.ts";

/** Check the format independently of whether the owner wants a prompt saved. */
async function unknownVersion(path: string, since: number) {
  if ((await stat(path)).mtimeMs < since) return;
  let version: string | undefined;
  let turn = false;
  for await (const { line } of lines(path, 0)) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row?.type === "session_meta") {
      if (!new CodexLog(row.payload).session) return;
      const value = row.payload?.cli_version;
      version = typeof value === "string" ? value : "(unknown version)";
    }
    if (row?.type !== "event_msg") continue;
    if (codexPrompt(row.payload)) return;
    if (row.payload?.type === "task_started") {
      // Goals and shell commands can start without a user message.
      const trigger = row.payload.turn_attribution?.turn_trigger;
      if (trigger === "user" || trigger === "queue") turn = true;
    }
  }
  return turn ? version : undefined;
}

export async function unknownCodexVersions(folder: string) {
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const versions = new Set<string>();
  for (const path of await filesOf([folder])) {
    const version = await unknownVersion(path, since);
    if (version) versions.add(version);
  }
  return versions;
}

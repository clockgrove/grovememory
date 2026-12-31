/**
 * Redacts the whole record again after `keep.txt` or `remove.txt` changed. It reads each message as it
 * was typed from Claude Code, Codex or GitHub Copilot CLI logs: `GROVEMEMORY_DIR=<folder> node src/redact-again.ts <folder of
 * logs>...`. Prints how many items changed, and why any was left as it was. Run it again for those.
 */
import { switches } from "./connect.ts";
import { redactHistory } from "./history-store.ts";
import { readLogs } from "./logs.ts";
import { folderIn, openRecord } from "./open.ts";
import type { MemoryRecord } from "./record.ts";
import { PLACEHOLDER } from "./redact.ts";

export async function redactAgain(record: MemoryRecord, folders: string[], settings: string) {
  const { allows } = await switches(settings);
  const saved = new Map<string, string>();
  for (const item of await record.items())
    if (item.kind === "message") saved.set(item.id, item.text);
  // Redaction can span lines, including their marks. Compare the literal runs either side
  // of placeholders, since counting marks would also count a literal "[pasted]" in an old log.
  const useOriginal = (id: string, text: string) => {
    const old = saved.get(id);
    if (old === undefined) return false;
    const parts = old.split(PLACEHOLDER);
    if (parts.length === 1) return old === text;
    const first = parts.shift() ?? "";
    const last = parts.pop() ?? "";
    if (!text.startsWith(first) || !text.endsWith(last)) return false;
    let from = first.length;
    for (let i = 1; i < parts.length; i += 2) {
      const part = parts[i] ?? "";
      const at = text.indexOf(part, from);
      if (at < 0) return false;
      from = at + part.length;
    }
    return from <= text.length - last.length;
  };
  // The record redacts what it is given here, so nothing is saved or printed as it was typed.
  return record.redo(readLogs(folders, async (message) => message, { allows, useOriginal }));
}

if (import.meta.main) {
  const folders = process.argv.slice(2);
  if (!folders.length) {
    console.error("Name at least one folder of logs.");
    process.exit(1);
  }
  await redactHistory(folderIn(process.env), folderIn(process.env, "GROVEMEMORY_CONFIG_DIR"));
  const result = await redactAgain(openRecord(), folders, process.env.GROVEMEMORY_CONFIG_DIR ?? "");
  console.log(JSON.stringify(result));
  if (Object.keys(result.failures).length) process.exitCode = 1;
}

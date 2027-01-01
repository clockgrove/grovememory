import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { historyFile, scanHistory } from "../../src/history-store.ts";

export async function rankHistory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "rank-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const record = join(root, "record"),
    logs = join(root, "projects");
  mkdirSync(logs);
  writeFileSync(join(logs, "kiln.jsonl"), "{}\n");
  await scanHistory({ record, settings: root, roots: [logs], readers: 1, projects: {} });
  const db = new DatabaseSync(historyFile(record));
  t.after(() => db.close());
  db.exec(`INSERT INTO sessions(n,harness,key,session) VALUES(1,'codex','wheel','wheel'),(2,'copilot','shed','shed');
 INSERT INTO projects(n,key,project) VALUES(1,'tiles','tiles'),(2,'pots','pots')`);
  return db;
}

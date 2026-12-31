import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { historyFile, historyFolder, scanHistory } from "../src/history-store.ts";
import { home } from "./helpers/setup.ts";

test("history hides labelled tool inputs in every layout on disk", async (t) => {
  const { env, logs, settings } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  const secrets: string[] = [];
  const content: object[] = [];
  for (const [name, prefix] of [
    ["--password", ""],
    ["--user", "potter:"],
    ["GLAZE_TOKEN", ""],
    ["Authorization: Bearer", ""],
  ] as const) {
    for (let i = 0; i < 5; i++) {
      const secret = "mulberryorchard" + (100 + content.length);
      secrets.push(secret);
      const value = prefix + secret;
      const input = [
        name + " " + value,
        { nameOfTool: "pottery", args: [...name.split(" "), value] },
        { [name]: [value] },
        [{ name, value }],
        [[name, value]],
      ][i];
      content.push({ type: "tool_use", name: "Bash", id: "tool" + content.length, input });
    }
  }
  await writeFile(
    join(logs, "kiln.jsonl"),
    JSON.stringify({
      type: "assistant",
      sessionId: "kiln",
      uuid: "row",
      timestamp: "2026-01-01T00:00:00Z",
      message: { content },
    }) + "\n",
  );
  await scanHistory({ settings, record, roots: [logs], projects: { kiln: "pots" } });
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  const rows = db.prepare("SELECT body FROM entries").all();
  assert.equal(rows.length, content.length);
  const folder = historyFolder(record);
  for (const file of await readdir(folder)) {
    const bytes = await readFile(join(folder, file));
    assert.deepEqual(
      secrets.filter((secret) => bytes.includes(secret)),
      [],
    );
  }
  for (const row of rows) assert.match(String(row.body), /\[secret:[a-f0-9]+\]/);
});

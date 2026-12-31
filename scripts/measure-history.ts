/** Compare fresh fills between checkouts, including every visible entry field except row order. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { historyFile, scanHistory } from "../src/history-store.ts";

const root = await mkdtemp(join(tmpdir(), "measure-fill-"));
try {
  const logs = join(root, "projects"),
    settings = join(root, "settings");
  await mkdir(logs);
  await mkdir(settings);
  const projects: Record<string, string> = {};
  const count = Number(process.argv[2] ?? 200);
  for (let i = 0; i < count; i++) {
    const sessionId = "kiln" + i;
    projects[sessionId] = "pots";
    const rows = Array.from({ length: 100 }, (_, n) => {
      const uuid = sessionId + "-" + n;
      const content =
        n % 3 === 0
          ? "Use blue glaze on piece " + n
          : n % 3 === 1
            ? [{ type: "text", text: "Checking the glaze for piece " + n }]
            : [{ type: "tool_use", id: uuid, name: "Bash", input: { command: "cat glaze.txt" } }];
      return JSON.stringify({
        uuid,
        sessionId,
        origin: { kind: "human" },
        timestamp: new Date(Date.UTC(2031, 0, 1, i, n)).toISOString(),
        type: n % 3 === 0 ? "user" : "assistant",
        message: { content },
      });
    });
    await writeFile(join(logs, sessionId + ".jsonl"), rows.join("\n") + "\n");
  }
  const times: number[] = [];
  let digest;
  for (let i = 0; i < 5; i++) {
    const record = join(root, "record" + i);
    const start = performance.now();
    await scanHistory({ record, settings, roots: [logs], projects, readers: 2 });
    times.push(Math.round(performance.now() - start));
    using db = new DatabaseSync(historyFile(record));
    const hash = createHash("sha256");
    let entries = 0;
    for (const { rowid: _rowid, ...row } of db
      .prepare("SELECT * FROM entries ORDER BY id")
      .iterate()) {
      hash.update(JSON.stringify(row));
      entries++;
    }
    assert.equal(entries, count * 100);
    const actual = hash.digest("hex");
    digest ??= actual;
    assert.equal(actual, digest);
  }
  console.log({ digest, times, medianMs: times.toSorted((a, b) => a - b)[2] });
} finally {
  await rm(root, { recursive: true, force: true });
}

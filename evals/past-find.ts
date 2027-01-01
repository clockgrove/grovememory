/** node evals/past-find.ts [path to a baseline checkout's src/past-exchange.ts] */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { historyFile, scanHistory } from "../src/history-store.ts";
import { findAnswer } from "../src/past-exchange.ts";

using root = mkdtempDisposableSync(join(tmpdir(), "rank-"));
const record = join(root.path, "record");
const logs = join(root.path, "projects");
mkdirSync(logs);
writeFileSync(join(logs, "kiln.jsonl"), "{}\n");
await scanHistory({
  record,
  settings: root.path,
  roots: [logs],
  readers: 1,
  projects: {},
});
using db = new DatabaseSync(historyFile(record));
db.exec(`INSERT INTO sessions(n,harness,key) VALUES(1,'codex','kiln');
INSERT INTO projects(n,key) VALUES(1,'tiles');
WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<300000)
INSERT INTO items(id,at,s,p,helper,kind,body,automated,log)
SELECT 'tile'||i,strftime('%FT%H:%M:%fZ',1900000000+i,'unixepoch'),1,1,'',
CASE i%5 WHEN 0 THEN 'typed' WHEN 1 THEN 'run' ELSE 'said' END,
'glaze '||i||CASE WHEN i%3!=0 THEN ' clay' ELSE '' END||
CASE WHEN i%7<4 THEN ' kiln' ELSE '' END||
CASE WHEN i%101=0 THEN ' porcelain' ELSE '' END||
CASE WHEN i%31=0 THEN ' cobalt' ELSE '' END||
substr(replace(hex(zeroblob(50)),'0',' pot'),1,4*(i%97)),0,1 FROM series`);
const hidden = new Set(Array.from({ length: 200 }, (_, i) => "tile" + (i * 1499 + 1)));
const ctx = { hidden, marks: new Map<string, string[]>(), local: (at: string) => at };
const filter = { where: "1", values: [], timed: false };
const questions = ["glaze", "clay", "kiln", "glaze porcelain", "clay cobalt"];
function measure(search: typeof findAnswer) {
  const times: number[] = [];
  const answers = questions.map((query) => {
    const start = performance.now();
    const answer = search(db, { query }, filter, filter, ctx, (row) => "#" + row.rowid, []);
    times.push(performance.now() - start);
    assert.match(answer, /#\d+/);
    return answer;
  });
  console.log(
    "ms",
    ...times.map((n) => n.toFixed(1)),
    "median",
    times.toSorted((a, b) => a - b)[2]!.toFixed(1),
  );
  return answers;
}
console.log(questions);
const baseline = process.argv[2];
const before =
  baseline && measure((await import(pathToFileURL(resolve(baseline)).href)).findAnswer);
const after = measure(findAnswer);
if (before) assert.deepEqual(after, before);

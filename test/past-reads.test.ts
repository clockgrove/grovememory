import assert from "node:assert/strict";
import { test } from "node:test";
import { findAnswer } from "../src/past-exchange.ts";
import { find } from "../src/past-find.ts";
import { rankHistory } from "./helpers/rank-history.ts";

test("a common word reads only the first page of metadata, even across a large tie", async (t) => {
  const db = await rankHistory(t);
  db.exec(`WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<20000)
 INSERT INTO items(n,id,at,s,p,kind,body,automated,log)
 SELECT i,'cup'||i,strftime('%FT%H:%M:%fZ',1900000000-i,'unixepoch'),1,1,'said',
 CASE WHEN i%10=0 THEN 'plain' ELSE 'glaze '||i END,0,1 FROM series`);
  let reads = 0;
  db.function("countRead", (at, kind) => {
    reads++;
    return Number(!!at && kind === "said");
  });
  const ctx = { hidden: new Set(["cup1"]), marks: new Map<string, string[]>(), local: String };
  const rows = find(
    db,
    { query: "glaze", kind: "said" },
    { where: "countRead(at,kind)", values: [], timed: false },
    ctx,
  )[0]!.rows;
  assert.deepEqual(
    rows.map((hit) => hit.row.rowid),
    [2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18],
  );
  assert.ok(reads >= 16 && reads <= 128, String(reads));
});

test("unrestricted answers skip absent and scarce kinds without draining other matches", async (t) => {
  const db = await rankHistory(t);
  db.exec(`WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<20000)
 INSERT INTO items(n,id,at,s,p,kind,body,automated,log,helper)
 SELECT i,'cup'||i,strftime('%FT%H:%M:%fZ',1900000000-i,'unixepoch'),1,1,'said',
 CASE WHEN i%10=0 THEN 'plain' ELSE 'glaze '||i||' '||hex(zeroblob(400)) END,0,1,'' FROM series`);
  let reads = 0;
  db.function("countRead", (at, kind) => {
    reads++;
    return Number(!!at && !!kind);
  });
  const ctx = { hidden: new Set(["cup1"]), marks: new Map<string, string[]>(), local: String };
  const window = { where: "1", values: [], timed: false };
  function answer() {
    reads = 0;
    const text = findAnswer(
      db,
      { query: "glaze" },
      { ...window, where: "countRead(at,kind)" },
      window,
      ctx,
      (row) => "#" + row.rowid,
      [],
    );
    assert.match(text, /#2\b/);
    assert.ok(reads > 0 && reads <= 128, String(reads));
    return text;
  }
  answer();
  db.exec("UPDATE items SET kind='typed' WHERE n BETWEEN 19991 AND 19993");
  assert.match(answer(), /#19991\b/);
});

test("a narrow time limit does not evaluate every matching row in score order", async (t) => {
  const db = await rankHistory(t);
  db.exec(`WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<2000)
 INSERT INTO items(n,id,at,s,p,kind,body,automated,log)
 SELECT i,'cup'||i,strftime('%FT%H:%M:%fZ',1900000000-i,'unixepoch'),1,1,'said','glaze '||i,0,1 FROM series`);
  let reads = 0;
  db.function("countRead", (at, kind) => {
    reads++;
    return Number(!!at && !!kind);
  });
  const ctx = { hidden: new Set(["cup1"]), marks: new Map<string, string[]>(), local: String };
  const to = new Date((1900000000 - 1998) * 1000).toISOString();
  const groups = find(
    db,
    { query: "glaze", to },
    { where: "countRead(at,kind) AND at<?", values: [to], timed: true },
    ctx,
  );
  assert.deepEqual(
    groups.flatMap((group) => group.rows.map((hit) => hit.row.rowid)),
    [1999, 2000],
  );
  assert.equal(reads, 2);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { findAnswer } from "../src/past-exchange.ts";
import { find } from "../src/past-find.ts";
import { filters } from "../src/past.ts";
import type { PastArgs } from "../src/past-tools.ts";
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
    { ...filters(db, { to }, "UTC")!, where: "countRead(at,kind) AND at<?" },
    ctx,
  );
  assert.deepEqual(
    groups.flatMap((group) => group.rows.map((hit) => hit.row.rowid)),
    [1999, 2000],
  );
  assert.equal(reads, 2);
});

test("scoped answers read ranked pages for broad limits and rare words", async (t) => {
  const db = await rankHistory(t);
  db.exec(`WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<20000)
 INSERT INTO items(n,id,at,s,p,kind,body,automated,log,helper)
 SELECT i,'cup'||i,strftime('%FT%H:%M:%fZ',1900000000-i,'unixepoch'),1,1,'said',
 CASE WHEN i%10=0 THEN 'plain' ELSE 'glaze' END||CASE WHEN i%200=2 THEN ' cobalt' ELSE '' END||' '||i||' '||hex(zeroblob(400)),0,1,'' FROM series`);
  const ctx = { hidden: new Set(["cup1"]), marks: new Map<string, string[]>(), local: String };
  let reads = 0;
  db.function("countRead", (at) => {
    reads++;
    return Number(!!at);
  });
  function answer(args: PastArgs) {
    const filter = filters(db, args, "UTC")!;
    reads = 0;
    const text = findAnswer(
      db,
      args,
      { ...filter, where: "countRead(at) AND " + filter.where },
      filters(db, { from: args.from, to: args.to }, "UTC")!,
      ctx,
      (row) => "#" + row.rowid,
      [],
    );
    return { text, reads };
  }
  const broad: PastArgs[] = [
    { project: "tiles" },
    { session: "wheel" },
    { harness: "codex" },
    { from: "2029-01-01" },
    { to: "2032-01-01" },
  ];
  const plain = answer({ query: "glaze" });
  const counts = broad.map((limit) => {
    const result = answer({ query: "glaze", ...limit });
    assert.equal(result.text, plain.text);
    return result.reads;
  });
  const rare = answer({
    query: "cobalt",
    project: "tiles",
    from: new Date((1900000000 - 10) * 1000).toISOString(),
  });
  assert.match(rare.text, /#2\b/);
  assert.ok(rare.reads > 0 && rare.reads <= 100, String(rare.reads));
  assert.ok(plain.reads > 0 && plain.reads <= 64);
  assert.deepEqual(
    counts,
    broad.map(() => plain.reads),
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { findAnswer } from "../src/past-exchange.ts";
import { candidates } from "../src/past-find.ts";
import { filters } from "../src/past.ts";
import type { PastArgs } from "../src/past-tools.ts";
import { rankHistory } from "./helpers/rank-history.ts";

test("generated visible orders match native FTS with omitted messages removed", async (t) => {
  const db = await rankHistory(t);
  const hidden = new Set<string>();
  const insert = db.prepare(
    "INSERT INTO items(n,id,at,s,p,kind,body,automated,log) VALUES(?,?,?,1,1,?,?,0,1)",
  );
  db.exec("BEGIN");
  for (let i = 1; i <= 900; i++) {
    const id = "pot" + i;
    const omit = i % 13 === 0;
    if (omit) hidden.add(id);
    insert.run(
      i,
      id,
      new Date(Date.UTC(2031, 1, 1, 0, i % 19)).toISOString(),
      ["typed", "message", "run", "said"][i % 4]!,
      "glaze ".repeat(i % 4) +
        "clay ".repeat(i % 17) +
        (i % 43 === 0 ? " cobalt " : "") +
        (omit ? "ochre ".repeat(150) : "") +
        i,
    );
  }
  db.exec("COMMIT");
  db.exec("UPDATE items SET durationMs=15 WHERE kind='run' AND n%8<4");
  function orders() {
    return ["glaze", "cobalt", "ochre", "clay glaze cobalt ochre", "glazed glazes"].map((query) => {
      const ctx = { hidden, marks: new Map<string, string[]>(), local: String };
      return candidates(db, { query }, filters(db, {}, "UTC")!, ctx).groups.map((g) =>
        Array.from(g.hits, (h) => h.rowid),
      );
    });
  }
  const actual = orders();
  db.prepare("DELETE FROM items WHERE id IN (SELECT value FROM json_each(?))").run(
    JSON.stringify([...hidden]),
  );
  hidden.clear();
  assert.deepEqual(actual, orders());
});

test("each limit finds both matches below hundreds of better scores", async (t) => {
  const db = await rankHistory(t);
  db.exec(`WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<700)
 INSERT INTO items(n,id,at,s,p,kind,body,automated,log)
 SELECT i,'cup'||i,'2031-02-02T00:00:00.000Z',1,1,'said','glaze',0,1 FROM series`);
  const limits: PastArgs[] = [
    { kind: "typed" },
    { session: "shed" },
    { project: "pots" },
    { harness: "copilot" },
    { from: "2031-02-03" },
    { to: "2031-02-02" },
  ];
  for (const args of limits) {
    const at = args.from ? "2031-02-03T00:00:00.000Z" : "2031-02-01T00:00:00.000Z";
    db.prepare(`INSERT INTO items(n,id,at,s,p,kind,body,automated,log)
 VALUES(701,'a',?,2,2,'typed','glaze clay',0,1),(702,'b',?,2,2,'typed','glaze clay clay',0,1)`).run(
      at,
      at,
    );
    const ctx = { hidden: new Set(["cup1"]), marks: new Map<string, string[]>(), local: String };
    const groups = candidates(
      db,
      { query: "glaze", ...args },
      filters(db, args, "UTC")!,
      ctx,
    ).groups;
    assert.deepEqual(
      groups.flatMap((g) => Array.from(g.hits, (h) => h.rowid)),
      [701, 702],
      JSON.stringify(args),
    );
    db.exec("DELETE FROM items WHERE n>700");
  }
});

test("an empty history with a hidden id has no entries", async (t) => {
  const db = await rankHistory(t);
  const ctx = { hidden: new Set(["cup1"]), marks: new Map<string, string[]>(), local: String };
  const all = filters(db, {}, "UTC")!;
  assert.match(findAnswer(db, { query: "glaze" }, all, all, ctx, String, []), /^No entries\.\n/);
});

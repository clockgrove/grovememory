import assert from "node:assert/strict";
import type { SQLOutputValue } from "node:sqlite";
import { test } from "node:test";
import { findAnswer, rankedAnswer } from "../src/past-exchange.ts";
import { filters } from "../src/past.ts";
import { rankHistory } from "./helpers/rank-history.ts";

const context = { hidden: new Set<string>(), marks: new Map<string, string[]>(), local: String };
const header = (row: Record<string, SQLOutputValue>) => "#" + row.rowid;

test("past_find scores each pool across kinds, and falls back to the same answer", async (t) => {
  const db = await rankHistory(t);
  const insert = db.prepare(
    "INSERT INTO items(n,id,at,s,p,kind,body,automated,log) VALUES(?,?,?,1,1,?,?,0,1)",
  );
  for (let i = 1; i <= 40; i++) {
    for (const [j, kind] of ["typed", "message", "run"].entries()) {
      const id = i * 3 + j;
      insert.run(id, "tile" + id, "2031-02-02T00:00:00.000Z", kind, "clay " + kind + " " + i);
    }
  }
  const filter = filters(db, {}, "UTC")!;
  const input: Parameters<typeof findAnswer> = [
    db,
    { query: "clay" },
    filter,
    filter,
    context,
    header,
    ["note"],
  ];
  const ordinary = findAnswer(...input);
  assert.match(ordinary, /^note\n#120\n/);
  for (const [pool, counts] of [
    [100, [34, 33, 33]],
    [60, [20, 20, 20]],
    [30, [10, 10, 10]],
  ] as const) {
    let actual: number[] = [];
    const result = await rankedAnswer(
      pool,
      async (_, texts) => {
        actual = ["typed", "message", "run"].map(
          (kind) => texts.filter((text) => text.includes(kind)).length,
        );
        return texts.map((text) => Number(text.includes("run 31")));
      },
      ...input,
    );
    assert.deepEqual(actual, counts);
    assert.deepEqual(result.match(/#\d+/g)?.sort(), ordinary.match(/#\d+/g)?.sort());
    assert.match(result, /^note\n#95\n/);
  }
  for (const score of [
    async () => undefined,
    async () => [1],
    async () => {
      throw Error("failed");
    },
  ])
    assert.equal(await rankedAnswer(30, score, ...input), ordinary);
});

test("typed matches use their visible last reply and the window with most query words", async (t) => {
  const db = await rankHistory(t);
  const insert = db.prepare(
    "INSERT INTO items(n,id,at,s,p,helper,kind,body,automated,log) VALUES(?,?,?,?,1,'',?,?,0,1)",
  );
  function add(id: number, kind: string, body: string, session = 1) {
    insert.run(id, "tile" + id, "2031-02-0" + id + "T00:00:00.000Z", session, kind, body);
  }
  add(1, "typed", "clay wheel");
  add(2, "said", "early private draft");
  add(3, "said", "clay " + "a ".repeat(900) + "clay cobalt finish");
  add(4, "typed", "clay glaze");
  add(5, "said", "hidden reply");
  add(6, "typed", "clay excluded");
  add(7, "typed", "clay vessel");
  add(8, "typed", "clay another session", 2);
  add(9, "said", "outside dates");
  const args = { query: "clay cobalt", session: "wheel", kind: "typed" as const, to: "2031-02-09" };
  const filter = filters(db, args, "UTC")!;
  const window = filters(db, { to: args.to }, "UTC")!;
  const ctx = { ...context, hidden: new Set(["tile5", "tile6"]) };
  const input: Parameters<typeof findAnswer> = [db, args, filter, window, ctx, header, []];
  const ordinary = findAnswer(...input);
  assert.match(ordinary, /^#7\n/);
  let sent: string[] = [];
  const result = await rankedAnswer(
    100,
    async (query, texts) => {
      sent = [query, ...texts];
      return texts.map((text) => Number(text.includes("finish")));
    },
    ...input,
  );
  assert.deepEqual(sent, [
    "clay cobalt",
    "clay vessel",
    "clay glaze",
    "clay wheel",
    "a ".repeat(591) + "clay cobalt finish",
  ]);
  assert.match(result, /^#1\n/);
  assert.doesNotMatch(result, /hidden|excluded|another session|outside dates/);
  assert.equal(await rankedAnswer(100, async () => undefined, ...input), ordinary);
});

test("a single kind keeps its unscored tail in ordinary order", async (t) => {
  const db = await rankHistory(t);
  const insert = db.prepare(
    "INSERT INTO items(n,id,at,s,p,kind,body,automated,log) VALUES(?,?,?,1,1,'run',?,0,1)",
  );
  for (let i = 1; i <= 60; i++) insert.run(i, "pot" + i, "2031-03-01T00:00:00.000Z", "pot " + i);
  const args = { query: "pot", kind: "run" as const };
  const filter = filters(db, args, "UTC")!;
  const input: Parameters<typeof findAnswer> = [
    db,
    args,
    filter,
    filters(db, {}, "UTC")!,
    context,
    header,
    [],
  ];
  const ordinary = findAnswer(...input);
  assert.equal(ordinary.match(/#\d+/g)?.length, 60);
  for (const pool of [30, 60, 100]) {
    let count = 0;
    assert.equal(
      await rankedAnswer(
        pool,
        async (_, texts) => {
          count = texts.length;
          return texts.map(() => 1);
        },
        ...input,
      ),
      ordinary,
    );
    assert.equal(count, Math.floor(pool / 3));
  }
});

test("answer-only matches score the visible proposal with the typed reply", async (t) => {
  const db = await rankHistory(t);
  db.exec(`INSERT INTO items(n,id,at,s,p,helper,kind,body,answering,answeringAt,automated,log) VALUES
 (1,'proposal','2031-03-01T00:00:00.000Z',1,1,'','said','use cobalt',NULL,NULL,0,1),
 (2,'reply','2031-03-02T00:00:00.000Z',1,1,'','typed','yes','use cobalt','2031-03-01T00:00:00.000Z',0,1)`);
  const args = { query: "cobalt", kind: "typed" as const };
  const filter = filters(db, args, "UTC")!;
  for (const hidden of [new Set<string>(), new Set(["proposal"])]) {
    let sent: string[] = [];
    const result = await rankedAnswer(
      30,
      async (_, texts) => {
        sent = texts;
        return [1];
      },
      db,
      args,
      filter,
      filters(db, {}, "UTC")!,
      { ...context, hidden },
      header,
      [],
    );
    assert.deepEqual(sent, hidden.size ? ["yes"] : ["use cobalt\nyes"]);
    assert.equal(result.includes("Answering #1"), !hidden.size);
  }
});

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { forgetHistory, historyFile, redactHistory, scanHistory } from "../src/history-store.ts";
import { snapshot } from "../src/past-moment.ts";
import { hash } from "../src/history-reader.ts";
import { day } from "./helpers/items.ts";
import { home } from "./helpers/setup.ts";

test("moment looks up running calls and the latest visible entries by index", async (t) => {
  const { settings, logs, env } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  const folder = join(logs, "pots");
  await mkdir(settings, { recursive: true });
  await mkdir(folder);
  const message = (n: number, content: unknown, type = "assistant") => ({
    timestamp: day(n),
    uuid: "u" + n,
    type,
    message: { content },
    origin: { kind: "human" },
  });
  const run = (name: string) => ({
    type: "tool_use",
    id: name,
    name: "Bash",
    input: { command: name },
  });
  async function log(sessionId: string, ...messages: object[]) {
    await writeFile(
      join(folder, sessionId + ".jsonl"),
      messages.map((m) => JSON.stringify({ ...m, sessionId }) + "\n").join(""),
    );
  }
  await log(
    "kiln",
    message(1, [{ type: "text", text: "Ready to release violet?" }]),
    message(2, "Yes", "user"),
    message(3, [run("mix"), run("stale")]),
    message(4, [{ type: "text", text: "waiting" }]),
    message(5, [run("sift"), run("weigh")]),
    message(15, [{ type: "tool_result", tool_use_id: "mix", content: "finished" }], "user"),
    message(16, [{ type: "text", text: "done" }]),
  );
  for (let i = 6; i <= 14; i++)
    await log("wheel" + i, message(i, [{ type: "text", text: "spinning" }]));
  await scanHistory({ record, settings, roots: [logs], readers: 1 });
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  const prepared = t.mock.method(db, "prepare");
  const filter = { where: "1", values: [], timed: false };
  const result = snapshot(db, day(14), filter, new Set());
  const queries = prepared.mock.calls.map((call) => call.arguments[0]);
  prepared.mock.restore();
  const plans = queries
    .flatMap((sql) =>
      db
        .prepare("EXPLAIN QUERY PLAN " + sql)
        .all()
        .map((r) => r.detail),
    )
    .join("\n");
  assert.doesNotMatch(plans, /SCAN (?:items|i|c|later)\b|SEARCH \w+ .*\(at<\?\)/);
  for (const index of ["bySession", "byEnd", "unfinished"])
    assert.match(plans, new RegExp("SEARCH .* " + index + " "));
  assert.deepEqual(
    result.running.map((r) => String(r.body).split("\n").at(-1)),
    ["mix"], // the others never got a result, and eight sessions wrote after theirs did
  );
  assert.deepEqual(
    result.sessions.map((s) => s.rows[0]!.session),
    ["wheel14", "wheel13", "wheel12", "wheel11", "wheel10", "wheel9", "wheel8", "wheel7"],
  );
  const earlier = snapshot(db, day(12), filter, new Set());
  assert.deepEqual(
    earlier.sessions.map((s) => s.rows[0]!.session),
    ["kiln", "wheel12", "wheel11", "wheel10", "wheel9", "wheel8", "wheel7", "wheel6"],
  );
  assert.deepEqual(
    earlier.sessions[0]!.rows.map((r) => String(r.body).split("\n").at(-1)),
    ["stale", "waiting", "sift", "weigh"],
  );
  assert.deepEqual(
    earlier.running.map((r) => String(r.body).split("\n").at(-1)),
    ["mix", "sift", "weigh"],
  );
  assert.equal(earlier.sessions[0]!.next, day(16));
  assert.equal(result.more, true);
  assert.equal(result.omitted, false);
  const hidden = new Set([
    String(db.prepare("SELECT id FROM entries WHERE kind='typed'").get()!.id),
  ]);
  const early = snapshot(db, day(2), filter, hidden);
  assert.equal(early.omitted, true);
  assert.deepEqual(
    early.sessions[0]!.rows.map((r) => r.at),
    [day(1)],
  );
  assert.deepEqual(snapshot(db, day(15), filter, new Set()).running, []);
  assert.deepEqual(snapshot(db, day(16), filter, new Set()).running, []);

  const answer = db.prepare("SELECT body FROM words WHERE words MATCH 'answering:released'");
  assert.equal(answer.get()?.body, "Yes");
  const violet = db.prepare("SELECT body FROM words WHERE words MATCH 'answering:violet'");
  assert.equal(violet.get()?.body, "Yes");
  await writeFile(join(settings, "remove.txt"), "violet\n");
  await redactHistory(record, settings);
  assert.equal(violet.get(), undefined);
  assert.equal(answer.get()?.body, "Yes");
  forgetHistory(record, "before", day(2));
  assert.equal(answer.get(), undefined);
  assert.equal(db.prepare("SELECT body FROM entries WHERE kind='typed'").get()?.body, "Yes");
});

test("a version five store refills while keeping removals, exclusions and links", async (t) => {
  const { logs, settings, env } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  await mkdir(join(logs, "pots"));
  await writeFile(
    join(logs, "pots", "tiles.jsonl"),
    [1, 2]
      .map(
        (n) =>
          JSON.stringify({
            uuid: "tile" + n,
            timestamp: day(n),
            sessionId: "tiles",
            type: "user",
            origin: { kind: "human" },
            message: { content: n === 1 ? "lost" : "releases" },
          }) + "\n",
      )
      .join(""),
  );
  const scan = () => scanHistory({ record, settings, roots: [logs], readers: 1 });
  await scan();
  forgetHistory(record, "before", day(2));
  {
    using db = new DatabaseSync(historyFile(record));
    db.exec(`PRAGMA user_version=5;
 INSERT INTO aliases VALUES('old','new');
 INSERT INTO helpers VALUES('child','parent');
 DELETE FROM items;`);
  }
  await scan();
  using db = new DatabaseSync(historyFile(record), { readOnly: true });
  assert.equal(
    db.prepare("SELECT body FROM words WHERE words MATCH 'released'").get()?.body,
    "releases",
  );
  assert.equal(db.prepare("SELECT count(*) n FROM items").get()?.n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM removed").get()?.n, 1);
  assert.equal(db.prepare("SELECT current FROM aliases WHERE legacy='old'").get()?.current, "new");
  assert.equal(
    db.prepare("SELECT parent FROM helpers WHERE child='child'").get()?.parent,
    "parent",
  );
  assert.equal(db.prepare("SELECT until FROM limits WHERE scope='all'").get()?.until, day(2));
});

test("the preferred copy from a later log replaces the indexed question", async (t) => {
  const { logs, settings, env } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  const folder = join(logs, "pots");
  await mkdir(folder);
  const paths = ["a", "b"]
    .map((name) => join(folder, name + ".jsonl"))
    .sort((a, b) => (hash(a) < hash(b) ? 1 : -1));
  for (const [i, question] of ["porcelain", "copper"].entries()) {
    const rows = [
      {
        uuid: "question" + i,
        type: "assistant",
        timestamp: day(1),
        message: { content: [{ type: "text", text: question }] },
      },
      {
        uuid: "answer",
        type: "user",
        origin: { kind: "human" },
        timestamp: day(2),
        message: { content: "Yes" },
      },
    ];
    await writeFile(
      paths[i]!,
      rows.map((r) => JSON.stringify({ ...r, sessionId: "kiln" }) + "\n").join(""),
    );
    await scanHistory({ record, settings, roots: [logs], readers: 1 });
    using db = new DatabaseSync(historyFile(record), { readOnly: true });
    const get = db.prepare("SELECT body FROM words WHERE words MATCH ?");
    assert.equal(get.get("answering:" + question)?.body, "Yes");
    if (i) assert.equal(get.get("answering:porcelain"), undefined);
  }
});

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { historyFile, scanHistory } from "../src/history-store.ts";
import { DatabaseSync } from "node:sqlite";
import { past } from "../src/past.ts";
import type { PastName } from "../src/past-tools.ts";
import { home } from "./helpers/setup.ts";

test("local session windows, exact continuation and shared passage budget", async (t) => {
  const { logs, settings, env } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(settings, { recursive: true });
  await mkdir(join(logs, "pots"));
  const at = (i: number) => new Date(Date.UTC(2031, 3, 1, 9, i)).toISOString();
  for (const [sessionId, customTitle, count] of [
    ["kiln-long", "Émail red", 201],
    ["kiln-other", "Émail green", 1],
  ] as const) {
    const rows: object[] = [{ type: "custom-title", sessionId, customTitle }];
    for (let i = 0; i < count; i++)
      rows.push({
        uuid: sessionId + i,
        sessionId,
        timestamp: at(i),
        type: "user",
        origin: { kind: "human" },
        message: { content: "tile" + i + " " + sessionId + " " + "x".repeat(800) + " end" + i },
      });
    await writeFile(
      join(logs, "pots", sessionId + ".jsonl"),
      rows.map((r) => JSON.stringify(r) + "\n").join(""),
    );
  }
  await scanHistory({ record, settings, roots: [logs], readers: 1 });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at(1)) });
  async function call(name: PastName, input: object) {
    const response = await past(name, input, { ...env, GROVEMEMORY_TIME_ZONE: "America/Chicago" });
    const text = response.content[0]!.text;
    assert.equal(response.isError, false, text);
    assert.ok(text.length < 29000);
    return text;
  }
  const numbers = (text: string) => Array.from(text.matchAll(/^#(\d+) /gm), (m) => Number(m[1]));
  for (const [name, args] of [
    ["past_read", { at: "2031-04-01T04:00" }],
    ["past_typed", {}],
    ["past_find", { query: "tile0" }],
    ["past_grep", { pattern: "tile0" }],
  ] as const) {
    for (const session of ["kiln-", "émAIL"]) {
      const text = await call(name, {
        ...args,
        session,
        from: "2031-04-01T04:00",
        to: "2031-04-01T04:01",
      });
      assert.equal(numbers(text).length, 2);
      for (const colour of ["red", "green"])
        assert.ok(
          text.includes(
            "Apr 1, 4:00 AM claude-code kiln-" +
              (colour === "red" ? "long" : "other") +
              " · person · typed\n> Émail " +
              colour,
          ),
        );
    }
    assert.match(await call(name, { ...args, session: "empty" }), /No matching session/);
  }
  const session = "kiln-long";
  const page = await call("past_typed", { session });
  assert.equal(numbers(page).length, 60);
  assert.match(page, /tile141 [\s\S]*tile200 /);
  assert.ok(page.includes('"to":"' + at(141) + '"'));
  assert.match(await call("past_typed", { session, to: at(141) }), /tile81 [\s\S]*tile140 /);
  using db = new DatabaseSync(historyFile(record));
  const ids = db
    .prepare("SELECT rowid FROM entries WHERE session=? ORDER BY at")
    .all(session)
    .map((r) => Number(r.rowid));
  const entry = ids[100]!;
  const around = await call("past_read", { entry });
  assert.deepEqual(numbers(around), ids.slice(95, 113));
  assert.ok(around.includes('"entry":' + ids[94] + "}"));
  assert.ok(around.includes('"entry":' + ids[113] + "}"));
  assert.deepEqual(numbers(await call("past_read", { entry, before: 0, after: 0 })), [entry]);
  assert.deepEqual(numbers(await call("past_read", { entry, before: 100, after: 100 })), ids);
  assert.deepEqual(
    numbers(await call("past_read", { session, at: "2031-04-01T05:40" })),
    ids.slice(95, 112),
  );
  db.prepare("UPDATE items SET answering=?,answeringAt=?,body=? WHERE n=?").run(
    "z".repeat(600) + "answer end",
    at(99),
    "OK",
    entry,
  );
  const short = await call("past_typed", { session, from: at(100), to: at(101) });
  assert.match(short, /Answering Apr 1, 5:39 AM:\n> \[…\]z+answer end\n> OK/);
});

test("grep and typed page through entries sharing a timestamp", async (t) => {
  const { logs, settings, env } = await home(t);
  await mkdir(settings, { recursive: true });
  await mkdir(join(logs, "pots"));
  const timestamp = "2031-04-01T09:00:00.000Z";
  const rows = Array.from({ length: 61 }, (_, i) =>
    JSON.stringify({
      sessionId: "tiles",
      uuid: "tile" + i,
      timestamp,
      type: "user",
      origin: { kind: "human" },
      message: { content: "glaze " + i },
    }),
  );
  await writeFile(join(logs, "pots/tiles.jsonl"), rows.join("\n") + "\n");
  await scanHistory({ record: env.GROVEMEMORY_DIR, settings, roots: [logs], readers: 1 });
  for (const [name, args, sizes] of [
    ["past_grep", { pattern: "glaze" }, [25, 25, 11]],
    ["past_typed", {}, [60, 1]],
  ] as const) {
    let to: string | undefined;
    const ids: number[] = [];
    for (const size of sizes) {
      const response = await past(name, { ...args, to }, env);
      const text = response.content[0]!.text;
      assert.equal(response.isError, false, text);
      const page = Array.from(text.matchAll(/^#(\d+) /gm), (m) => Number(m[1]));
      assert.equal(page.length, size);
      ids.unshift(...page);
      to = text.match(/"to":"([^"]+)"/)?.[1];
      assert.equal(to, ids.length < 61 ? timestamp + "#" + page[0] : undefined);
    }
    assert.deepEqual(
      ids,
      Array.from({ length: 61 }, (_, i) => i + 1),
    );
  }
});

import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect, isConnected } from "../src/connect.ts";
import { look } from "../src/hook.ts";
import { createSaver } from "../src/saving.ts";
import { feedRun } from "./helpers/feed.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function copies(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "partial-"));
  t.after(() => rm(root, { recursive: true }));
  const home = join(root, "home");
  const other = join(root, "other");
  const away = join(root, "away");
  const folders = [home, other];
  for (const folder of folders) await mkdir(folder);
  await writeFile(join(home, "gate.jsonl"), "");
  const { run } = await feedRun(t, { folders });
  const { settings } = run.options;
  const origins = join(settings, "origins");
  await connect(settings, "gate", true);
  for (const [session_id, parent] of [
    ["middle", "gate"],
    ["leaf", "middle"],
  ] as const) {
    const transcript_path = join(other, session_id + ".jsonl");
    const row = {
      uuid: "row",
      timestamp: "2031-04-01T09:00:00Z",
      sessionId: session_id,
      forkedFrom: { sessionId: parent },
    };
    await writeFile(transcript_path, JSON.stringify(row) + "\n");
    assert.equal(await isConnected(settings, { session_id, transcript_path }), true);
  }
  await rm(join(other, "middle.jsonl"));
  const saver = createSaver(run, {
    read: () => {},
    interrupt: () => false,
    requestRound: () => {},
  });
  t.after(saver.stop);
  const scan = async () => {
    saver.changed();
    await saver.over();
  };
  return { home, other, away, folders, settings, origins, scan };
}

test("partial scans preserve origins and hook positions for unseen logs", async (t) => {
  const { other, away, folders, settings, origins, scan } = await copies(t);
  const check = async (source?: string) => {
    const news = await look(
      { session_id: "gate", hook_event_name: "SessionStart", source },
      folders,
      settings,
      async () => testRedactor(),
    );
    await news?.saved();
    return JSON.parse(await readFile(join(settings, "looks", "gate.json"), "utf8"));
  };
  const before = await check();
  assert.ok(before.done[join(other, "leaf.jsonl")] > 0);
  await rename(other, away);
  await scan();
  assert.deepEqual((await readdir(origins)).sort(), ["leaf", "middle"]);
  const after = await check("compact");
  assert.deepEqual(after.done, before.done);
  assert.deepEqual(after.context, before.context);
});

test("returning logs keep a copy connected through its deleted parent", async (t) => {
  const { other, away, settings, origins, scan } = await copies(t);
  await rename(other, away);
  await scan();
  await rename(away, other);
  await scan();
  assert.equal(
    await isConnected(settings, { session_id: "leaf", transcript_path: join(other, "leaf.jsonl") }),
    true,
  );
  assert.equal(await readFile(join(origins, "leaf"), "utf8"), "gate");
});

test("complete scans remove stale origins even with an empty project", async (t) => {
  const { home, origins, scan } = await copies(t);
  await mkdir(join(home, "empty"));
  await scan();
  assert.deepEqual(await readdir(origins), ["leaf"]);
  assert.equal(await readFile(join(origins, "leaf"), "utf8"), "gate");
});

test("an unreadable linked project also defers ancestry changes", async (t) => {
  const { home, away, origins, scan } = await copies(t);
  await symlink(away, join(home, "project"), "dir");
  await scan();
  assert.equal(await readFile(join(origins, "leaf"), "utf8"), "middle");
});

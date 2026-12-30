import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect, connected, isConnected } from "../src/connect.ts";
import { filesOf } from "../src/logs.ts";

async function transcripts(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "copies-"));
  t.after(() => rm(root, { recursive: true }));
  const origins = join(root, "origins");
  const log = async (sessionId: string, parent?: string) => {
    const transcript_path = join(root, sessionId + ".jsonl");
    const row = {
      uuid: "row",
      timestamp: "2031-04-01T09:00:00Z",
      sessionId,
      ...(parent && { forkedFrom: { sessionId: parent } }),
    };
    await writeFile(transcript_path, JSON.stringify(row) + "\n");
    return isConnected(root, { session_id: sessionId, transcript_path });
  };
  return { root, origins, log };
}

test("only live copies keep origins across full log scans", async (t) => {
  const { root, origins, log } = await transcripts(t);
  assert.equal(await log("gate"), false);
  await connect(root, "gate", true);
  assert.equal(await log("fork", "gate"), true);
  assert.deepEqual(await readdir(origins), ["fork"]);
  assert.equal(await readFile(join(origins, "fork"), "utf8"), "gate");
  await writeFile(join(origins, "gate"), "");
  await log("gone", "gate");
  await rm(join(root, "gone.jsonl"));
  const { pruneOrigins } = await import("../src/connect.ts");
  await pruneOrigins(root, await filesOf([root]));
  assert.deepEqual(await readdir(origins), ["fork"]);
  assert.deepEqual(await connected(root), [
    { session: "fork", copyOf: "gate" },
    { session: "gate" },
  ]);
});

test("live copies inherit through missing logs up to an explicit switch", async (t) => {
  const { root, origins, log } = await transcripts(t);
  await log("gate");
  await connect(root, "gate", true);
  assert.equal(await log("copy", "gate"), true);
  assert.equal(await log("twice", "copy"), true);
  assert.equal(await log("middle", "copy"), true);
  assert.equal(await log("third", "middle"), true);
  assert.equal(await log("muted", "copy"), true);
  await connect(root, "muted", false);
  assert.equal(await log("child", "muted"), false);
  for (const id of ["copy", "middle", "muted"]) await rm(join(root, id + ".jsonl"));

  const { pruneOrigins } = await import("../src/connect.ts");
  await pruneOrigins(root, await filesOf([root]));
  assert.deepEqual((await readdir(origins)).sort(), ["child", "third", "twice"]);
  assert.equal(await isConnected(root, { session_id: "twice" }), true);
  assert.deepEqual(await connected(root), [
    { session: "gate" },
    { session: "third", copyOf: "gate" },
    { session: "twice", copyOf: "gate" },
  ]);
  await connect(root, "gate", false);
  await connect(root, "muted", true);
  assert.deepEqual(await connected(root), [
    { session: "child", copyOf: "muted" },
    { session: "muted" },
  ]);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs, { mkdir, readdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { extendPast } from "../src/past-copy.ts";
import { past } from "../src/past.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

const message = (id: string) => ({
  kind: "message" as const,
  id,
  session: id,
  saidAt: day(1),
  text: "blue glaze",
});
async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "past-race-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const record = join(root, "record");
  const folder = new LocalFolder(record);
  const writer = new MemoryRecord(folder, testRedactor());
  const ready = new Ready(record);
  await writer.add(message("original"));
  await ready.make(writer);
  return { root, record, folder, writer, ready };
}

test("past tools open only additions across successive publications", async (t) => {
  const { root, record, folder, writer } = await setup(t);
  const settings = join(root, "settings"),
    logs = join(root, "logs");
  await mkdir(join(logs, "pots"), { recursive: true });
  await connect(settings, "kiln", true);
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    JSON.stringify({
      uuid: "u1",
      timestamp: day(1),
      sessionId: "kiln",
      origin: { kind: "human" },
      type: "user",
      message: { content: "blue glaze" },
    }) + "\n",
  );
  await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" } });
  const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings };
  const reads = t.mock.method(LocalFolder.prototype, "read");
  const additions = MemoryRecord.prototype.additions;
  let pending: string[] = [];
  t.mock.method(
    MemoryRecord.prototype,
    "additions",
    async function (this: MemoryRecord, paths: string[]) {
      const added = await additions.call(this, paths);
      const next = pending.shift();
      if (next) await writer.add(message(next));
      return added;
    },
  );
  for (const [name, args] of [
    ["past_find", { query: "blue" }],
    ["past_grep", { pattern: "blue" }],
    ["past_read", { session: "kiln", at: day(1) }],
  ] as const) {
    const ids = ["z", "b", "a"].map((letter) => letter + name);
    const scan = folder.pastStamps()!;
    await writer.add(message(ids[0]!));
    // Reproduce a publication immediately after the initial directory check.
    t.mock.method(LocalFolder.prototype, "directories", () => scan.directories, { times: 1 });
    pending = ids.slice(1);
    reads.mock.resetCalls();
    const result = await past(name, args, env, "kiln", undefined, {
      record,
      result: Promise.resolve(scan),
      save: (batch) => extendPast(join(record, "holding.db"), batch),
    });
    assert.match(result.content[0]!.text, /blue glaze/);
    const opened = reads.mock.calls.flatMap(({ arguments: [path] }) =>
      path.startsWith("items/") ? [path.split("/").at(-1)] : [],
    );
    assert.deepEqual(
      opened,
      ids.map((id) => id + ".md"),
    );
  }
});

test("a replacement or erasure during additions invalidates the prepared item", async (t) => {
  for (const erase of [false, true]) {
    const { folder, writer, ready } = await setup(t);
    await writer.add(message("new"));
    const reader = new MemoryRecord(folder, testRedactor());
    const additions = reader.additions.bind(reader);
    reader.additions = async (paths) => {
      const added = await additions(paths);
      if (erase) await writer.erase("original");
      else await writer.put({ ...message("original"), session: "changed" });
      return added;
    };
    const result = await ready.past(reader);
    assert.deepEqual(result.sessions, erase ? ["new"] : ["new", "changed"]);
  }
});

test("a search cannot clear an erasing writer invisible in its PID namespace", async (t) => {
  const { record, folder, writer } = await setup(t);
  const dir = join(record, "changing");
  const remove = fs.rm;
  let checked = false;
  t.mock.method(process, "kill", () => {
    throw Object.assign(new Error("No such process"), { code: "ESRCH" });
  });
  t.mock.method(fs, "rm", async (...args: Parameters<typeof remove>) => {
    if (String(args[0]).endsWith("/original.md")) {
      const notices = await readdir(dir);
      assert.equal(notices.length, 1);
      assert.equal(folder.changes(), undefined);
      assert.deepEqual(await readdir(dir), notices);
      checked = true;
    }
    return remove(...args);
  });
  syncBuiltinESMExports();
  try {
    await writer.erase("original");
    assert.ok(checked);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("an interrupted writer does not disable the busy snapshot", async (t) => {
  const { record, folder, writer, ready } = await setup(t);
  const dir = join(record, "changing");
  const stopped = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { LocalFolder } from "./src/storage.ts";
      fs.rm = () => process.exit(42);
      syncBuiltinESMExports();
      await new LocalFolder(process.argv[1]).remove("items/absent.md");
    `,
    record,
  ]);
  assert.equal(stopped.status, 42);
  assert.equal((await readdir(dir)).length, 1);

  await checkBusySnapshot(t, folder, writer, ready);
  assert.deepEqual(await readdir(dir), []);

  const live = randomUUID();
  using lock = new DatabaseSync(join(dir, live));
  lock.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
  assert.equal(folder.changes(), undefined);
  assert.deepEqual(await readdir(dir), [live]);
});

test("continuous publication cannot keep a past search waiting", async (t) => {
  const { folder, writer, ready } = await setup(t);
  await checkBusySnapshot(t, folder, writer, ready);
});

async function checkBusySnapshot(
  t: TestContext,
  folder: LocalFolder,
  writer: MemoryRecord,
  ready: Ready,
) {
  const reader = new MemoryRecord(folder, testRedactor());
  const additions = reader.additions.bind(reader);
  let published = 0;
  const publish = () => writer.add(message("burst-" + published++));
  await publish();
  reader.additions = async (paths) => {
    const added = await additions(paths);
    if (published < 12) await publish();
    return added;
  };
  const reads = t.mock.method(folder, "read");
  const result = await ready.past(reader);
  assert.ok(published < 12);
  assert.deepEqual(result.sessions, ["burst-0", "burst-1", "burst-2", "burst-3", "original"]);
  assert.equal(
    reads.mock.calls.filter(
      ({ arguments: [path] }) => path.startsWith("items/") && path.endsWith("/original.md"),
    ).length,
    0,
  );
}

test("a destructive change on the last busy pass invalidates the snapshot", async (t) => {
  for (const erase of [false, true]) {
    const { folder, writer, ready } = await setup(t);
    const reader = new MemoryRecord(folder, testRedactor());
    await writer.add(message("burst-0"));
    let pass = 0;
    const additions = reader.additions.bind(reader);
    reader.additions = async (paths) => {
      const added = await additions(paths);
      if (++pass < 4) await writer.add(message("burst-" + pass));
      else if (erase) await writer.erase("original");
      else await writer.put({ ...message("original"), session: "changed" });
      return added;
    };
    const result = await ready.past(reader);
    assert.deepEqual(result.sessions, [
      "burst-0",
      "burst-1",
      "burst-2",
      "burst-3",
      ...(erase ? [] : ["changed"]),
    ]);
  }
});

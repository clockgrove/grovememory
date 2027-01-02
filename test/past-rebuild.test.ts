import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const original = {
  kind: "message" as const,
  id: "original",
  session: "kiln",
  saidAt: day(1),
  text: "Use red clay.",
};

async function setup(t: TestContext) {
  const { env, logs, settings } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  const writer = new MemoryRecord(new LocalFolder(record), testRedactor());
  assert.ok(await writer.add(original));
  const ready = new Ready(record);
  await ready.make(writer);
  const file = join(record, "holding.db");
  using db = new DatabaseSync(file);
  assert.ok(db.prepare("SELECT 1 FROM past").get());
  db.exec("PRAGMA application_id = 0");
  return { env, logs, settings, record, writer, ready, file };
}

function duringRead(t: TestContext, change: () => Promise<void>) {
  const read = LocalFolder.prototype.read;
  let changed = false;
  return t.mock.method(
    LocalFolder.prototype,
    "read",
    async function (this: LocalFolder, path: string) {
      const content = await read.call(this, path);
      if (!changed && path.endsWith("/original.md")) {
        changed = true;
        await change();
      }
      return content;
    },
  );
}

test("past_find rebuilds an obsolete copy across additions", async (t) => {
  const { env, logs, settings, record, writer } = await setup(t);
  await mkdir(join(logs, "pots"));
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
  const reads = duringRead(t, async () => {
    assert.ok(await writer.add({ ...original, id: "addition" }));
  });
  async function search() {
    reads.mock.resetCalls();
    const result = await past("past_find", { query: "blue" }, env, "kiln");
    assert.match(result.content[0]!.text, /blue glaze/);
    return reads.mock.calls.flatMap(({ arguments: [path] }) =>
      path.startsWith("items/") ? [basename(path)] : [],
    );
  }
  assert.deepEqual(await search(), ["original.md"]);
  assert.deepEqual(await search(), ["addition.md"]);
  assert.deepEqual(await search(), []);
});

for (const action of ["replace", "redo", "erase"]) {
  test(`strict rebuild rejects a concurrent ${action}`, async (t) => {
    const { record, writer, ready, file } = await setup(t);
    let finished = false;
    duringRead(t, async () => {
      if (action === "replace") {
        assert.equal(await writer.put({ ...original, session: "changed" }), "changed");
      } else if (action === "redo") {
        const redacting = new MemoryRecord(
          new LocalFolder(record),
          testRedactor({ names: ["clay"] }),
        );
        assert.equal((await redacting.redo([original])).changed, 1);
      } else {
        await writer.erase(original.id);
      }
      finished = true;
    });
    const input = await ready.past(new MemoryRecord(new LocalFolder(record), testRedactor()));
    assert.ok(finished);
    assert.deepEqual(input.sessions, ["kiln"]);
    using db = new DatabaseSync(file, { readOnly: true });
    assert.deepEqual(db.prepare("SELECT * FROM past").all(), []);
  });
}

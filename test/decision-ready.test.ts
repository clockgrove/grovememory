import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { reread } from "../src/reread.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function fixture(t: TestContext, text: string) {
  const folder = await mkdtemp(join(tmpdir(), "decision-ready-"));
  const ready = new Ready(folder);
  t.after(async () => {
    await ready.over();
    await rm(folder, { recursive: true });
  });
  const record = new MemoryRecord(
    new LocalFolder(folder),
    testRedactor(),
    undefined,
    undefined,
    ready.changing,
  );
  await record.add({
    kind: "message",
    id: "gate",
    session: "a",
    saidAt: day(1),
    text,
  });

  const version = () => {
    const db = new DatabaseSync(join(folder, "holding.db"), { readOnly: true });
    try {
      return db.prepare("SELECT version FROM made").get()?.version;
    } finally {
      db.close();
    }
  };
  return { folder, ready, record, version };
}

test("writeDecisions leaves no later publication in holding.db", async (t) => {
  const { ready, record, version } = await fixture(t, "Thank you.");
  const { models } = scripted({ writes: {} });
  const publications = [];
  for (const selected of [undefined, ["gate"]]) {
    await writeDecisions(record, search, models, { selected });
    const atReturn = version();
    await ready.over();
    const settled = version();
    assert.equal(typeof settled, "string");
    publications.push({ atReturn, settled });
  }
  assert.notEqual(publications[0]?.settled, publications[1]?.settled);
  assert.deepEqual(
    publications.map((p) => p.atReturn),
    publications.map((p) => p.settled),
  );
});

test("script-only reread leaves no later publication in holding.db", async (t) => {
  const opening = "Run the nightly job.";
  const { folder, ready, record, version } = await fixture(t, opening);
  await writeFile(join(folder, "not-mine"), opening);
  await ready.make(record);
  const before = version();
  const previous = process.env.GROVEMEMORY_CONFIG_DIR;
  process.env.GROVEMEMORY_CONFIG_DIR = folder;
  try {
    await reread(["--apply", "gate"], record, () => {});
    const atReturn = version();
    await ready.over();
    const settled = version();
    assert.equal(typeof settled, "string");
    assert.notEqual(settled, before);
    assert.equal(atReturn, settled);
  } finally {
    if (previous === undefined) delete process.env.GROVEMEMORY_CONFIG_DIR;
    else process.env.GROVEMEMORY_CONFIG_DIR = previous;
  }
});

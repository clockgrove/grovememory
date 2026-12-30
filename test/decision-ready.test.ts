import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("writeDecisions leaves no later publication in holding.db", async (t) => {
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
    text: "Thank you.",
  });
  const { models } = scripted({ writes: {} });

  const version = () => {
    const db = new DatabaseSync(join(folder, "holding.db"), { readOnly: true });
    try {
      return db.prepare("SELECT version FROM made").get()?.version;
    } finally {
      db.close();
    }
  };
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

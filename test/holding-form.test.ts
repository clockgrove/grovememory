import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Ready } from "../src/ready.ts";

test("holding.db tables match their numbered form", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "form-"));
  t.after(() => rm(folder, { recursive: true }));
  const path = join(folder, "holding.db");
  await writeFile(path, "");
  const ready = new Ready(folder);
  assert.equal(ready.state(), "missing");
  const db = new DatabaseSync(path);
  try {
    const schema = db
      .prepare("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => row.sql);
    assert.deepEqual(
      { version: db.prepare("PRAGMA user_version").get()?.user_version, schema },
      {
        version: 3,
        schema: [
          "CREATE TABLE entry (place TEXT, since TEXT, until TEXT, kept TEXT)",
          "CREATE TABLE made (version TEXT, renamed TEXT)",
          "CREATE TABLE message (id TEXT PRIMARY KEY, matters INTEGER) WITHOUT ROWID",
          "CREATE INDEX of_place ON entry (place)",
          "CREATE TABLE past (data TEXT, stamps TEXT, digest TEXT)",
          "CREATE TABLE pending (n INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT, pid INTEGER, touches TEXT)",
        ],
      },
    );
    db.exec("PRAGMA user_version=0; DROP TABLE entry");
    assert.equal(ready.state(), "missing");
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 3);
    assert.ok(db.prepare("SELECT * FROM entry"));
  } finally {
    db.close();
  }
});

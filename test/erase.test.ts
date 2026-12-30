import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, type TestContext, test } from "node:test";
import { ScriptedEmbedder } from "@clockgrove/groveindex";
import { heldEntries, historyEntries } from "../src/answers.ts";
import { erase } from "../src/erase.ts";
import type { Item } from "../src/items.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { openSearch } from "../src/search.ts";
import { LocalFolder } from "../src/storage.ts";
import { does, late, retract, said, tap } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

let folder: string;
let ready: Ready;
let record: MemoryRecord;
beforeEach(async (t) => {
  folder = await mkdtemp(join(tmpdir(), "erase-"));
  ready = new Ready(join(folder, "record"));
  record = open();
  (t as TestContext).after(async () => {
    await ready.over();
    await rm(folder, { recursive: true });
  });
});
const open = (storage = new LocalFolder(join(folder, "record")), redactor = testRedactor()) =>
  new MemoryRecord(storage, redactor, undefined, undefined, ready.changing);
const add = async (...items: Item[]) => {
  for (const { receivedAt: _, ...item } of items) await record.add(item);
};
const ids = async (from = record) => (await from.items()).map(({ id }) => id).sort();

/** The files that have a word in them, in any case. */
async function filesWith(word: string) {
  const all = await readdir(folder, { recursive: true, withFileTypes: true });
  const found: string[] = [];
  for (const entry of all.filter((one) => one.isFile())) {
    const text = await readFile(join(entry.parentPath, entry.name), "latin1");
    if (text.toLowerCase().includes(word)) found.push(entry.name);
  }
  return found;
}

const NOTE: Item = { ...late, id: "n", kind: "note", session: "b", basis: "inferred", text: "oak" };
/** What was read from a message about an otter, and from others. */
const items = [
  ...said("gate", 1, { text: "oil the gate" }),
  ...said("walrus", 2, { text: "paint the otter", ...does("replaces", "gate", "yes") }),
  ...said("shed", 3, { text: "paint the shed", ...does("narrows", "walrus", "yes") }),
  // A leaning taken up in the next message is said again in the leaning's words.
  ...said(
    ...([
      "walrus-up",
      4,
      { text: "an otter for the door", ...does("replaces", "walrus") },
    ] as const),
    { text: "do it" },
  ),
  tap("walrus", "still true", 5),
  retract("t-walrus-5"),
  NOTE,
];
const KEPT = ["gate", "m-gate", "m-shed", "m-walrus-up", "n", "shed"];

test("a message goes with all that was read from it, and every copy of it", async () => {
  await add(...items);
  await ready.make(record);
  const env = { GROVEMEMORY_INDEX_DIR: join(folder, "index") };
  const search = await openSearch(env, {
    embedder: new ScriptedEmbedder(64, { inputs: ["text"] }),
  });
  await search.search(await record.items(), "otter");
  const briefs = join(folder, "briefs");
  await mkdir(briefs);
  const lines = [
    { text: "Paint the otter.", ids: ["gate", "walrus"] },
    { text: "Oil the gate.", ids: ["gate"] },
  ];
  await writeFile(join(briefs, "a.json"), JSON.stringify({ by: "w", lines, asSaid: [] }));
  await writeFile(join(folder, "record/tmp/left"), "---\nid: m-walrus\ntext: otter"); // by a stop
  const before = await filesWith("otter");
  for (const name of ["m-walrus.md", "holding.db", "a.json", "left"])
    assert.ok(before.includes(name));
  assert.ok(before.some((name) => name.endsWith(".lance")));

  const { near, ...result } = await erase(record, "walrus", { briefs, search });
  assert.deepEqual([result, near.sort()], [{ items: 5, isIndexClear: true }, ["gate", "shed"]]);
  await ready.over();
  await search.close();
  // Nothing is left for the next session's start to make again.
  const db = new DatabaseSync(join(folder, "record/holding.db"));
  assert.deepEqual(db.prepare("SELECT item FROM pending").all(), []);
  db.close();
  assert.deepEqual(await filesWith("otter"), []);
  assert.deepEqual(await ids(), KEPT);
  assert.deepEqual(JSON.parse(await readFile(join(briefs, "a.json"), "utf8")).lines, [lines[1]]);
});

test("the rest is listed as before once something that it names is gone", async () => {
  await add(...items);
  const running = open();
  await running.items();
  await record.erase("m-walrus");
  // Also in a process that had read it before.
  const left = await running.items();
  assert.equal(await running.get("walrus"), undefined);
  assert.deepEqual(left.map(({ id }) => id).sort(), KEPT);
  assert.deepEqual(
    heldEntries(left, {})
      .entries.map(({ id }) => id)
      .sort(),
    ["gate", "shed"],
  );
  assert.deepEqual(
    historyEntries(left, "shed").map(({ id }) => id),
    ["shed"],
  );
});

test("nothing that was erased comes back, nor what is made from it later", async () => {
  await add(...items);
  const { receivedAt: _, ...message } = items[2] as Item;
  await erase(record, "m-walrus");
  const redactor = testRedactor();
  redactor.redact = () => assert.fail("It was read again.");
  assert.equal(await open(undefined, redactor).add(message), undefined);
  assert.equal(await record.put(message), "erased");
  const { receivedAt: __, ...late } = tap("walrus", "wrong", 9);
  assert.equal(await record.add(late), undefined);
  assert.deepEqual(
    [await record.knows("m-walrus"), await record.knows("t-walrus-9")],
    [true, true],
  );
  assert.deepEqual(await ids(), KEPT);
});

test("an erase that was stopped at any point is finished by another process", async () => {
  await add(...items);
  for (let after = 0; ; after++) {
    let left = after;
    class Stopping extends LocalFolder {
      override async remove(path: string) {
        if (!left--) throw new Error("It was stopped.");
        await super.remove(path);
      }
    }
    const isDone = await open(new Stopping(join(folder, "record")))
      .erase("m-walrus")
      .then(
        () => true,
        () => false,
      );
    const other = open();
    await other.finishErasing();
    assert.deepEqual([await ids(other), await filesWith("paint the otter")], [KEPT, []]);
    if (isDone) break;
    await rm(join(folder, "record"), { recursive: true });
    record = open();
    await add(...items);
  }
});

test("an item that another process is just adding is erased too", async () => {
  const redactor = testRedactor();
  const redact = redactor.redact.bind(redactor);
  redactor.redact = async (...given) => {
    await record.erase("m-shed");
    return redact(...given);
  };
  const [message] = said("shed", 1) as [Item];
  assert.equal(await open(undefined, redactor).add(message), undefined);
  assert.deepEqual(await ids(), []);
});

test("only a message or a note is erased, and a note goes alone", async () => {
  await add(...items);
  await assert.rejects(erase(record, "t-walrus-5"), /That is a correction/);
  await assert.rejects(erase(record, "none"), /Nothing in the record/);
  assert.equal((await erase(record, "n")).items, 1);
  assert.deepEqual(await record.erased(), ["n"]);
  // Asked for again, as after a stop, there is nothing left to do.
  assert.equal((await erase(record, "n")).items, 0);
});

test("erase reports the missing usage folder even when index and briefs are configured", async () => {
  await add(...said("walrus", 1));
  const output = execFileSync(process.execPath, ["src/erase.ts", "m-walrus"], {
    encoding: "utf8",
    env: {
      GROVEMEMORY_DIR: join(folder, "record"),
      GROVEMEMORY_INDEX_DIR: join(folder, "index"),
      GROVEMEMORY_BRIEF_DIR: join(folder, "briefs"),
    },
  });
  assert.match(output, /Not looked at, as it is not set: GROVEMEMORY_USAGE_DIR/);
});

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { z } from "zod";
import { type Decision, Item, Judge, projectName } from "../src/items.ts";
import { openRecord } from "../src/open.ts";
import { erase } from "../src/erase.ts";
import { strays } from "./helpers/strays.ts";
import { MemoryRecord, type NewItem } from "../src/record.ts";
import { dueAgain, writeDecisions } from "../src/decide.ts";
import { lookAtGitHub } from "../src/events.ts";
import { readEvidence } from "../src/evidence.ts";
import { day, readingOf, said, tap } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { Progress, SetupError } from "../src/failure.ts";
import { Redactor } from "../src/redact.ts";
import { LocalFolder } from "../src/storage.ts";
import { TEST_KEY, testRedactor } from "./helpers/redactor.ts";

let dir: string;
beforeEach(async (t) => {
  dir = await mkdtemp(join(tmpdir(), "record-"));
  (t as import("node:test").TestContext).after(() => rm(dir, { recursive: true }));
});

const on = (day: string, redactor = testRedactor()) =>
  new MemoryRecord(new LocalFolder(dir), redactor, () => new Date(day));
const message = (text: string, more = {}): NewItem => ({
  id: "m1",
  kind: "message",
  saidAt: "2031-04-01T09:00:00.000Z",
  session: "a",
  text,
  ...more,
});

test("a late item is filed by the day received and keeps the time it was said", async () => {
  const added = await on("2031-04-05T01:00:00Z").add(message("plant the beans"));
  assert.deepEqual(await readdir(join(dir, "items")), ["2031-04-05"]);
  assert.equal(added?.saidAt, "2031-04-01T09:00:00.000Z");
  assert.deepEqual(await openRecord({ GROVEMEMORY_DIR: dir }).items(), [added]);
  assert.deepEqual(await on("2031-04-09").get("m1"), added);
});

test("text survives exactly", async () => {
  const odd = "---\nid: other\n---\n\n```yaml\n---\nkey: 1\n```\r\n\ttab \n\n---\n";
  const code = `Done:\n  paint("the shed first, then the gate, and the fence when the weather allows it")\n    \nshed()\n`;
  for (const [n, text] of [odd, code, "", "\n\nlead", "\uFEFFmark", "trail  \n\n"].entries()) {
    const added = await on("2031-04-05").add(message(text, { id: `m${n}`, answering: text }));
    assert.equal(added?.text, text);
    assert.deepEqual(await on("2031-04-05").get(`m${n}`), added);
  }
  await assert.rejects(on("2031-04-05").add(message("half \uD83D", { id: "half" })), /exactly/);
});

test("an id is taken once, on any day and between writers", async () => {
  const writers = Array.from({ length: 8 }, (_, n) =>
    on(`2031-04-0${n + 1}`).add(message(`writer ${n}`)),
  );
  const added = (await Promise.all(writers)).filter((item) => item);
  assert.equal(added.length, 1);
  assert.equal(await on("2031-05-01").add(message("again")), undefined);
  assert.deepEqual(await on("2031-05-01").items(), added);
});

test("an add that stopped before its item was written can be repeated", async () => {
  await new LocalFolder(dir).create("ids/m1", "2031-04-02T00:00:00.000Z");
  assert.deepEqual(
    [await on("2031-04-05").get("m1"), await on("2031-04-05").items()],
    [undefined, []],
  );
  assert.equal(
    (await on("2031-04-05").add(message("beans")))?.receivedAt.slice(0, 10),
    "2031-04-02",
  );
});

test("a half-written file is never read as an item", async () => {
  const record = on("2031-04-05");
  await record.add(message("beans"));
  await writeFile(join(dir, "tmp", "draft"), "---\nid: m2\n");
  assert.equal((await record.items()).length, 1);
  await writeFile(join(dir, "items/2031-04-05/m2.md"), "---\nid: m2\n");
  assert.deepEqual(
    (await record.items()).map((item) => item.id),
    ["m1"],
  );
});

test("ids cannot leave the folder, and the folder must be named in full", async () => {
  await assert.rejects(on("2031-04-05").add(message("x", { id: "../m1" })));
  assert.throws(() => openRecord({}), /GROVEMEMORY_DIR/);
  assert.throws(() => openRecord({ GROVEMEMORY_DIR: "memory" }), /GROVEMEMORY_DIR/);
});

test("an item is read from the disk once", async () => {
  const folder = new LocalFolder(dir);
  const reads: string[] = [];
  const read = folder.read.bind(folder);
  folder.read = (path) => (reads.push(path), read(path));
  const record = new MemoryRecord(folder, testRedactor());
  await record.add(message("beans"));
  const first = await record.items();
  await record.add(message("peas", { id: "m2" }));
  assert.deepEqual((await record.items()).slice(0, 1), first);
  assert.equal(reads.filter((path) => path.startsWith("items/")).length, 2);
});

test("a project is a name alone, with no owner, user or path", async () => {
  for (const from of ["git@host:someone/My.Shed.git", "/home/someone/My.Shed/", "C:\\x\\my.shed"])
    assert.equal(projectName(from), "my.shed");
  assert.equal(projectName("the shed"), "the-shed");
  await assert.rejects(on("2031-04-05").add(message("x", { project: "someone/shed" })));
});

const names = ["Marisol", "Juniper"];
/** What every decision has beside its texts. */
const decided = {
  lasts: "standing",
  holdsBack: false,
  applies: "unknown",
  does: [],
} satisfies Partial<Decision>;

/** A value of a schema, with `text` wherever it takes one. It fails on a schema it does not know. */
function filled(schema: z.ZodType, text: string): unknown {
  // The reader supplies its own model identity, including the version.
  if (schema === Judge) return { name: "a", family: "a", version: "1" };
  const accepts = [text, "m1", "shed", "2031-04-01T09:00:00.000Z"];
  if (schema instanceof z.ZodOptional) return filled(schema.unwrap() as z.ZodType, text);
  if (schema instanceof z.ZodArray) return [filled(schema.element as z.ZodType, text)];
  if (schema instanceof z.ZodUnion) return filled(schema.options[0] as z.ZodType, text);
  if (schema instanceof z.ZodLiteral) return schema.value;
  if (schema instanceof z.ZodNumber) return 1;
  if (schema instanceof z.ZodBoolean) return true;
  if (schema instanceof z.ZodEnum) return schema.options[0];
  if (schema instanceof z.ZodObject) {
    const fields: [string, z.ZodType][] = Object.entries(schema.shape);
    return Object.fromEntries(fields.map(([name, field]) => [name, filled(field, text)]));
  }
  const value = accepts.find((one) => schema.safeParse(one).success);
  if (value === undefined)
    throw new Error("Teach this test, and check that src/items.ts finds the text.");
  return value;
}

test("every text of every kind of item is redacted, nested ones too", async () => {
  const record = on("2031-04-05");
  await record.add(message("beans"));
  for (const kind of Item.options) {
    const { receivedAt: _, ...item } = filled(kind, "password: Quince7orchard") as Item;
    const id = `x-${item.kind}`;
    const names = item.kind === "spending" ? { step: "a", models: [] } : {};
    const added = await record.add({ ...item, id, ...names } as NewItem);
    assert.match(added?.text ?? "", /^password: \[secret:/, item.kind);
    assert.doesNotMatch(JSON.stringify(added), /Quince7/, item.kind);
  }
});

test("only what a model wrote from the record is not read for names", async () => {
  const read: string[] = [];
  const names = async (text: string) => (read.push(text), []);
  const record = on("2031-04-05", testRedactor({ names }));
  await record.add(message("beans"));
  const saidAt = "2031-04-01T09:00:00.000Z";
  const decision = { kind: "decision", saidAt, text: "Beans.", ...decided } as const;
  await record.add({ ...decision, id: "d1", message: "m1", words: "beans" });
  assert.equal(read.length, 1);
  await record.add({ ...decision, id: "d2", message: "elsewhere", words: "beans" });
  assert.equal(read.length, 2);
  await record.add({ kind: "note", id: "n1", saidAt, session: "a", basis: "inferred", text: "x" });
  await record.add({ kind: "retraction", id: "r1", saidAt, item: "n1", text: "Ask Juniper." });
  assert.equal(read.length, 4);
});

test("a quote stays as it is in the message, though alone it reads otherwise", async () => {
  const id = "k3Rz8Qw1Lm5Tx7Vb2Nc9Yd4Hf6Js0Pg3Ua8E";
  const record = on("2031-04-05");
  await record.add(message(`it is at https://fernhollow.example/d/${id}`));
  const saidAt = "2031-04-01T09:00:00.000Z";
  const quote = { id: "d1", kind: "decision", message: "m1", words: id, saidAt } as const;
  const saved = await record.add({ ...decided, ...quote, text: `The plan is ${id}.` });
  assert.equal(saved?.kind === "decision" && saved.words, id);
  assert.match(saved?.text ?? "", /^The plan is \[secret:\w+\]\.$/);
});

test("concurrent first saves share the key check and retry after a failed claim", async () => {
  let attempts = 0;
  class Folder extends LocalFolder {
    override async list(folder: string) {
      return folder === "erased" ? [] : super.list(folder);
    }
    override async create(path: string, text: string) {
      if (path === "redaction-key" && ++attempts === 1) throw new Error("claim failed");
      return super.create(path, text);
    }
  }
  const record = new MemoryRecord(new Folder(dir), testRedactor());
  const save = () => ["m1", "m2"].map((id) => record.add(message("beans", { id })));
  const failed = await Promise.allSettled(save());
  assert.equal(attempts, 1);
  assert.ok(failed.every((result) => result.status === "rejected"));
  assert.deepEqual(await record.items(), []);
  await Promise.all(save());
  assert.equal(attempts, 2);
  assert.equal((await record.items()).length, 2);
});

test("nothing is saved when redaction cannot run or has another key", async () => {
  const names = { find: () => Promise.reject(new Error("down")), filter: async () => [] };
  const down = new Redactor(async () => ({ key: TEST_KEY, keep: [], remove: [], names }));
  await assert.rejects(on("2031-04-05", down).add(message("beans")), /down/);
  assert.equal(await on("2031-04-05").get("m1"), undefined);
  assert.ok(await on("2031-04-05").add(message("beans")));
  const other = on("2031-04-05", testRedactor({ key: Buffer.alloc(32, 8) }));
  await assert.rejects(other.add(message("peas", { id: "m2" })), SetupError);
});

test("reading the originals again puts back what the list now keeps, for every process", async () => {
  const before = on("2031-04-05", testRedactor({ names }));
  const texts = ["Juniper and Marisol", "ask Juniper"];
  const originals = texts.map((text, at) => message(text, { id: `m${at + 1}` }));
  for (const item of originals) await before.add(item);
  const saidAt = "2031-04-01T09:00:00.000Z";
  const words = (await before.get("m2"))?.text ?? "";
  const text = "Juniper is asked.";
  const decision = { id: "s1", kind: "decision", saidAt, message: "m2" } as const;
  await before.add({ ...decided, ...decision, text, words });
  await before.items();

  const after = on("2031-05-01", testRedactor({ names, keep: ["juniper"] }));
  assert.deepEqual(await after.redo(originals), { changed: 3, failures: {} });
  const [first, second, third] = await before.items();
  assert.match(first?.text ?? "", /^Juniper and \[person:\w+\]$/);
  assert.equal(second?.text, "ask Juniper");
  assert.partialDeepStrictEqual(third, { words: "ask Juniper", text });
  assert.equal(first?.receivedAt.slice(0, 10), "2031-04-05");
  assert.deepEqual(await after.redo(originals), { changed: 0, failures: {} });
  assert.equal(await after.add(originals[0] as NewItem), undefined);
  const other = await after.redo([message("ask", { saidAt: "2031-04-02T09:00:00.000Z" })]);
  assert.deepEqual(other, { changed: 0, failures: { MoreThanTextDiffers: 1 } });
});

test("a word that is private after all leaves the message and its exact quote alike", async () => {
  const before = on("2031-04-05");
  const original = message("ask Juniper, then paint");
  await before.add(original);
  const saidAt = "2031-04-01T09:00:00.000Z";
  const decision = { id: "s1", kind: "decision", saidAt, message: "m1" } as const;
  const texts = { words: "ask Juniper", text: "Juniper is asked, not Marisol." };
  await before.add({ ...decided, ...decision, ...texts });
  // It sees the name in the message, and not in the few words of the quote.
  const names = async (text: string) => (text.includes("paint") ? ["Juniper"] : ["Marisol"]);
  const { changed } = await on("2031-05-01", testRedactor({ names })).redo([original]);
  assert.equal(changed, 2);
  const [said, quote] = await before.items();
  assert.ok(quote?.kind === "decision" && said?.text.startsWith(quote.words));
  assert.match(quote.text, /^\[person:\w+\] is asked, not \[person:\w+\]\.$/);
});

test("a word that is to be removed leaves a repeat and its reading in the same run", async () => {
  const before = on("2031-04-05");
  const saidAt = "2031-04-01T09:00:00.000Z";
  const text = "Juniper is asked.";
  const originals = ["m1", "m2"].map((id) => message("ask her", { id }));
  for (const one of originals) await before.add(one);
  const does: Decision["does"] = [{ to: "a1", how: "again", checked: [] }];
  const repeat = { ...decided, words: "ask her", does };
  const reading = { kind: "reading", message: "m2", by: "one", saidAt, text: "" } as const;
  await before.add({
    ...decided,
    id: "a1",
    kind: "decision",
    saidAt,
    message: "m1",
    text,
    words: "ask her",
  });
  await before.add({ ...reading, id: "m2-r", decisions: [{ ...repeat, sentence: text }] });
  await before.add({ ...repeat, id: "a0", kind: "decision", saidAt, message: "m2", text });
  const after = on("2031-05-01", testRedactor({ remove: ["juniper"] }));
  assert.deepEqual(await after.redo(originals), { changed: 3, failures: {} });
  assert.doesNotMatch(JSON.stringify(await after.items()), /Juniper/);
});

test("versioned items survive older readers until explicitly erased", async () => {
  const writer = on("2031-04-05");
  const files = new LocalFolder(dir);
  const path = (id: string) => `items/2031-04-05/${id}.md`;
  const original = await writer.add(message("a private fragment"));
  const markdown = await readFile(join(dir, path("m1")), "utf8");
  assert.match(markdown, /^---\nversion: 1\n/);
  await files.replace(path("m1"), markdown.replace("version: 1\n", ""));
  const reader = on("2031-04-05");
  assert.deepEqual(await reader.get("m1"), original);
  await strays(files);
  const newer = markdown.replace("version: 1", "version: 2");
  await files.replace(path("m1"), newer);
  await assert.rejects(reader.put(message("replace")), /Restart or update/);
  for (const [id, field] of [
    ["extra", "other: value"],
    ["nested", "renamed:\n  - was: old\n    now: new\n    extra: true"],
  ] as const) {
    await files.create(path(id), markdown.replace("id: m1", `id: ${id}\n${field}`));
  }
  assert.deepEqual(await reader.items(), []);
  assert.equal(await reader.get("m1"), undefined);
  for (const id of ["extra", "nested", "m1"]) assert.equal(reader.skipped(id)?.why, "newer");
  assert.equal(await reader.knows("m1"), true);
  assert.equal(await reader.add(message("duplicate", { id: "extra" })), undefined);
  assert.equal(await files.read("ids/extra"), undefined);
  assert.deepEqual(await reader.redo([message("replace")]), {
    changed: 0,
    failures: { SkippedItem: 4 },
  });
  await reader.add(message("kept", { id: "here" }));
  assert.equal((await erase(reader, "here")).items, 1);
  assert.equal(await files.read(path("m1")), newer);
  assert.equal((await erase(reader, "m1")).items, 1);
  assert.equal(await files.read(path("m1")), undefined);
  assert.equal(await files.read("ids/m1"), undefined);
  assert.equal(await reader.add(message("back")), undefined);
  assert.ok(await files.read(path("extra")));
});

test("a failed file read leaves the rest available and is retried", async () => {
  const writer = on("2031-04-05");
  const first = await writer.add(message("green"));
  const second = await writer.add(message("blue", { id: "m2" }));
  let down = true;
  class Folder extends LocalFolder {
    override async read(path: string) {
      if (down && path.endsWith("/m1.md")) throw new Error("private details");
      return super.read(path);
    }
  }
  const reader = new MemoryRecord(new Folder(dir), testRedactor());
  assert.deepEqual(await reader.items(), [second]);
  assert.equal(reader.skipped("m1")?.message, "Item m1 is unreadable.");
  down = false;
  assert.deepEqual(await reader.items(), [first, second]);
  assert.equal(reader.skipped("m1"), undefined);
});

async function occupied(items: Item[]) {
  const record = on(day(1));
  for (const { receivedAt: _, ...item } of items) await record.add(item);
  const files = new LocalFolder(dir);
  const block = (id: string, body = "") => files.create(`items/2031-04-01/${id}.md`, body);
  const { models } = scripted({ writes: {} });
  const stop = new AbortController();
  const progress = new Progress(1, stop.signal);
  models.answer = async () => {
    stop.abort();
    throw new Error("Unexpected model call");
  };
  return { record, block, models, progress, stop };
}

test("a skipped GitHub day costs no requests", async () => {
  const { record, block, models, progress, stop } = await occupied(
    said("wait", 1, { lasts: "until", until: "new hinges", holdsBack: true, applies: ["shed"] }),
  );
  await block("github-6b86b273ff34fce19d6b804eff5a3f57-2031-04-01");
  const repositories = new Map([["shed", { id: "1", address: "robin/shed" }]]);
  await lookAtGitHub(
    record,
    models,
    repositories,
    {
      nowCalled: async (address) => ({ address, id: "1", push: true }),
      happenedOn: async () => {
        stop.abort();
        return [];
      },
    },
    { progress, now: day(2) },
  );
  assert.equal(stop.signal.aborted, false);
});

test("a skipped evidence result costs no model calls", async () => {
  const { record, block, models, progress, stop } = await occupied([
    ...said("wait", 1, { lasts: "until", until: "dry", holdsBack: true }),
    ...said("next2", 2, { lasts: "once" }, { answering: "reply" }).slice(0, 1),
  ]);
  await block("m-next2-e");
  await readEvidence(record, models, { progress, now: day(3) });
  assert.equal(stop.signal.aborted, false);
});

test("a skipped correction reading costs no model calls", async () => {
  const { record, block, models, progress, stop } = await occupied([
    ...said("green", 1),
    ...readingOf("m-green"),
    tap("green", "wrong", 2),
  ]);
  const [due] = dueAgain(await record.items());
  assert.ok(due);
  await block(due.again.reading, "---\nversion: 2\n---\n\n");
  await writeDecisions(record, search, models, { progress });
  assert.equal(stop.signal.aborted, false);
});

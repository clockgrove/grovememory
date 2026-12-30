/** Runs the feeder's sync against the Worker itself, with made-up items in folders on this machine. */
import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, type TestContext, test } from "node:test";
import { createTestHarness } from "wrangler";
import { fromMarkdown, type Item, toMarkdown } from "../../src/items.ts";
import { MemoryRecord, type NewItem } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { openRecord } from "../../src/open.ts";
import { Ready } from "../../src/ready.ts";
import { openServer, Sync } from "../../src/sync.ts";
import { Usage } from "../../src/usage.ts";
import type { Env } from "../../src/worker.ts";
import { said, tap } from "../helpers/items.ts";
import { entry, keyOf, secrets } from "../helpers/keys.ts";
import { testRedactor } from "../helpers/redactor.ts";
import { workerWith } from "../helpers/worker.ts";

const keys = secrets(entry("feeder", "write"), entry("session", "read"));
const options = { workers: [workerWith(keys)] };
const server = createTestHarness(options);
before(async () => void (await server.listen()));
afterEach(() => server.reset());
after(() => server.close());

const bucket = async () => (await server.getWorker<Env>().getEnv()).BUCKET;
const pathsIn = async (prefix: string) =>
  (await (await bucket()).list({ prefix })).objects.map(({ key }) => key);
/** Every item in the bucket, by id. */
const served = async () => {
  const files = await bucket();
  const paths = await pathsIn("record/items/");
  const texts = await Promise.all(paths.map(async (path) => (await files.get(path))?.text()));
  return new Map(texts.map((text) => fromMarkdown(text ?? "")).map((item) => [item.id, item]));
};
const NOW = new Date("2031-04-05T12:00:00.000Z");

/** A computer with its folders. `sync` starts anew, as after a restart. */
async function computer(t: TestContext, redactor = testRedactor()) {
  const root = await mkdtemp(join(tmpdir(), "sync-"));
  t.after(() => rm(root, { recursive: true }));
  const settings = join(root, "settings");
  await mkdir(settings);
  const files = new LocalFolder(join(root, "record"));
  const record = openRecord({ GROVEMEMORY_DIR: join(root, "record") }, redactor);
  const ready = new Ready(join(root, "record"));
  const usage = new LocalFolder(join(root, "usage"));
  const { url } = await server.listen();
  /** What was sent, and what the server answered. */
  const sent: [string, number][] = [];
  /** After so many requests that change something, the server is gone. */
  const most = { sent: Number.POSITIVE_INFINITY };
  const env = {
    GROVEMEMORY_SERVER: `http://127.0.0.1:${new URL("/", url).port}`,
    GROVEMEMORY_SERVER_KEY: keyOf("feeder"),
  };
  const open = openServer(settings, env, async (to, init) => {
    if (init?.method && sent.length >= most.sent) throw new TypeError();
    const answer = await fetch(to, init);
    if (init?.method) sent.push([new URL(String(to)).pathname.slice(4), answer.status]);
    return answer;
  });
  const ask = await open?.ask(new AbortController().signal);
  assert.ok(ask);
  const failed: unknown[] = [];
  const start = () => {
    const sync = new Sync();
    return (more: { receive?: boolean; all?: boolean } = {}) =>
      sync.run({
        ...{ ask, record, usage, settings, now: NOW, receive: true, all: false, ...more },
        ...{ note: async () => {}, stop: new AbortController().signal, isAsked: () => false },
        fail: async (error) => void failed.push((error as Error).name),
      });
  };
  const itemsSent = () => sent.filter(([path]) => path.startsWith("items/"));
  return { root, settings, files, record, ready, usage, sent, itemsSent, most, failed, start };
}
const add = async (record: MemoryRecord, items: Item[]) => {
  for (const { receivedAt: _, ...item } of items) await record.add(item as NewItem);
};
const isThere = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const call = async (name: string, args: object) => {
  const answer = await server.fetch("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${keyOf("session")}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
      params: { name, arguments: args },
    }),
  });
  assert.equal(answer.status, 200);
  await answer.text();
};
const NOTE = { text: "Robin oils the hinge.", basis: "inferred", session: "b" };

const wrongComputer = {
  name: "SetupError",
  message: /server belongs to another computer.*separate server/,
};

test("ownership: first sync binds even an empty record and another sends nothing", async (t) => {
  const first = await computer(t);
  await first.start()();
  const id = await first.files.read("record-id");
  assert.ok(id);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const storage = await bucket();
  assert.equal(await (await storage.get("record/record-id"))?.text(), id);
  await call("add_note", NOTE);
  const other = await computer(t);
  await add(other.record, said("blue", 2));
  await writeFile(join(other.settings, "off"), "");
  await other.usage.replace("daily/before.json", "{}");
  const snapshot = async () => (await storage.list()).objects.map(({ key, etag }) => [key, etag]);
  const before = await snapshot();
  await assert.rejects(other.start()(), wrongComputer);
  assert.deepEqual(other.sent, []);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await other.files.read("record-id"), undefined);
  assert.deepEqual((await other.record.items()).map(({ id }) => id).sort(), ["blue", "m-blue"]);
  assert.equal(await isThere(join(other.settings, "off")), true);
});

test("ownership: simultaneous claims admit one record", async (t) => {
  const a = await computer(t);
  const b = await computer(t);
  await add(a.record, said("green", 1));
  await add(b.record, said("blue", 2));
  const results = await Promise.allSettled([a.start()(), b.start()()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const loser = results.find((r) => r.status === "rejected");
  assert.ok(loser);
  assert.match(loser.reason.message, wrongComputer.message);
  const winner = results[0].status === "fulfilled" ? "green" : "blue";
  assert.deepEqual(new Set((await served()).keys()), new Set([winner, "m-" + winner]));
});

test("adoption: an existing server takes the previous feeder's id automatically", async (t) => {
  const first = await computer(t);
  await add(first.record, said("green", 1));
  await first.start()();
  const storage = await bucket();
  await storage.delete("record/record-id");
  await first.files.remove("record-id");
  const other = await computer(t);
  await add(other.record, said("blue", 2));
  await assert.rejects(other.start()(), wrongComputer);
  assert.deepEqual(other.sent, []);
  assert.equal(await storage.get("record/record-id"), null);
  await first.start()();
  const id = await first.files.read("record-id");
  assert.ok(id);
  assert.equal(await (await storage.get("record/record-id"))?.text(), id);
  assert.deepEqual(first.failed, []);
});

test("moving: copied folders retain ownership and keep syncing", async (t) => {
  const first = await computer(t);
  await add(first.record, said("green", 1));
  await first.start()();
  const moved = await computer(t);
  await cp(first.root, moved.root, { recursive: true });
  const id = await moved.files.read("record-id");
  assert.ok(id);
  await add(moved.record, said("blue", 2));
  await moved.start()();
  assert.deepEqual(moved.failed, []);
  assert.deepEqual(moved.itemsSent(), [
    ["items/m-blue", 201],
    ["items/blue", 201],
  ]);
  assert.equal(await (await (await bucket()).get("record/record-id"))?.text(), id);
});

test("each item is sent once and in order, whenever the server or the feeder stops", async (t) => {
  const { record, itemsSent, most, start } = await computer(t);
  await add(record, [...said("green", 1), ...said("blue", 2)]);
  most.sent = 3; // the record id, the words to keep, and one item
  await assert.rejects(start()(), { name: "NoAnswer" });
  most.sent = Number.POSITIVE_INFINITY;
  const run = start();
  await run();
  await add(record, said("red", 3));
  await run({ receive: false });
  await start()();
  const ids = ["m-green", "green", "m-blue", "blue", "m-red", "red"];
  assert.deepEqual(
    itemsSent(),
    ids.map((id) => [`items/${id}`, 201]),
  );
  assert.deepEqual(new Set((await served()).keys()), new Set(ids));
});

test("an item that is redacted again takes the place of the one on the server", async (t) => {
  const { files, record, itemsSent, start } = await computer(t);
  await add(record, said("green", 1, { text: "Robin paints it." }));
  const run = start();
  await run();
  const again = new MemoryRecord(files, testRedactor({ remove: ["Robin"] }));
  await again.redo([]);
  await run({ receive: false });
  assert.deepEqual(itemsSent().at(-1), ["items/green", 200]);
  assert.match((await served()).get("green")?.text ?? "", /^\[private:\w+\] paints it\.$/);
});

test("a note comes here once, is read for names, and goes back without them", async (t) => {
  const { record, failed, start } = await computer(t, testRedactor({ names: ["Robin"] }));
  const run = start();
  await run();
  await call("add_note", NOTE);
  assert.equal((await run()).isNew, true);
  const [note, ...more] = await record.items();
  assert.deepEqual(more, []);
  assert.match(note?.text ?? "", /^\[person:\w+\] oils the hinge\.$/);
  assert.equal((await served()).get(note?.id ?? "")?.text, note?.text);
  assert.equal((await run()).isNew, false);
  assert.deepEqual(failed, []);
});

test("a correction from the server counts at once in what the hook gives", async (t) => {
  const { record, ready, start } = await computer(t);
  await add(record, said("green", 1, { applies: "everywhere" }));
  const run = start();
  await run();
  await ready.make(record);
  const held = () =>
    ready
      .held([""])
      ?.get("")
      ?.map(({ entry }) => entry.id);
  assert.deepEqual(held(), ["green"]);
  const { receivedAt: _, ...wrong } = tap("green", "wrong", 2);
  const answer = await server.fetch(`/v1/items/${wrong.id}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${keyOf("feeder")}` },
    body: toMarkdown({ ...wrong, receivedAt: NOW.toISOString() }),
  });
  assert.equal(answer.status, 201);
  await run();
  assert.deepEqual(held(), []);
});

test("a note that cannot be read for names now is tried again, and the rest goes on", async (t) => {
  let isDown = true;
  const names = async () => {
    if (isDown) throw new TypeError();
    return ["Robin"];
  };
  const { record, failed, itemsSent, start } = await computer(t, testRedactor({ names }));
  await call("add_note", NOTE);
  await record.add({
    ...{ id: "copy", kind: "copy", text: "", session: "b", of: "a" },
    ...{ until: NOW.toISOString(), saidAt: NOW.toISOString() },
  });
  const run = start();
  assert.equal((await run()).hasFailed, true);
  assert.deepEqual([failed, itemsSent()], [["TypeError"], [["items/copy", 201]]]);
  isDown = false;
  assert.deepEqual(await run(), { isNew: true, hasFailed: false });
});

test("the server refuses a private value once, and takes it when the owner's list keeps it", async (t) => {
  const { settings, record, itemsSent, failed, start } = await computer(
    t,
    testRedactor({ keep: ["shed@example.com"] }),
  );
  await add(record, said("post", 1, { text: "Write to shed@example.com." }));
  await add(record, said("green", 2));
  const run = start();
  await run();
  await run();
  const refused = itemsSent().filter(([, status]) => status === 422);
  assert.deepEqual(
    refused.map(([path]) => path),
    ["items/m-post", "items/post"],
  );
  assert.deepEqual(failed, ["ServerError", "ServerError"]);
  assert.deepEqual([...(await served()).keys()], ["green", "m-green"]);

  await writeFile(join(settings, "keep.txt"), "# ours\nshed@example.com\n");
  await run();
  assert.ok((await served()).has("post"));
  await server.update(options);
  await add(record, said("more", 2, { text: "Or to shed@example.com." }));
  await run({ receive: false });
  assert.ok((await served()).has("more"));
});

test("the switch works from either side, also while the feeder is stopped", async (t) => {
  const { settings, start } = await computer(t);
  const off = join(settings, "off");
  const isOffThere = async () => (await pathsIn("control/off")).length === 1;
  const both = async () => [await isThere(off), await isOffThere()];
  await start()();
  assert.deepEqual(await both(), [false, false]);
  for (const is of [true, false]) {
    await (is ? writeFile(off, "") : rm(off));
    await start()();
    assert.deepEqual(await both(), [is, is]);
  }
  for (const is of [true, false]) {
    const files = await bucket();
    await (is ? files.put("control/off", "") : files.delete("control/off"));
    await start()();
    assert.deepEqual(await both(), [is, is]);
  }
});

test("events go both ways, and a file that did not change is not sent again", async (t) => {
  const { usage, sent, start } = await computer(t);
  const mine = new Usage(usage, "hook");
  await mine.add({ kind: "health", at: NOW.toISOString() });
  await usage.replace("daily/2031-04-05.json", "{}");
  await call("what_holds", {});
  const run = start();
  await run();
  const { events } = await mine.events();
  assert.ok(events.some(({ kind, source }) => kind === "served" && source === "server"));
  const paths = ["events/2031-04-05/hook.ndjson", "daily/2031-04-05.json"];
  for (const path of paths)
    assert.equal(await (await (await bucket()).get(path))?.text(), await usage.read(path));
  // It is of no day, so it goes at once.
  await usage.replace("daily/before.json", "{}");
  await run();
  assert.equal((await pathsIn("daily/before.json")).length, 1);
  // An old one goes only when all is compared.
  await usage.replace("daily/2031-01-01.json", "{}");
  await run();
  assert.equal((await pathsIn("daily/2031-01-01")).length, 0);
  await run({ all: true });
  assert.equal((await pathsIn("daily/2031-01-01")).length, 1);
  const before = sent.length;
  await run({ all: true });
  assert.equal(sent.length, before);
});

test("what one side lost is told as a failure, and sent again", async (t) => {
  const { files, record, failed, start } = await computer(t);
  await add(record, said("green", 1));
  const run = start();
  await run();
  await run({ all: true });
  assert.deepEqual(failed, []);
  const [path = ""] = (await pathsIn("record/items/")).filter((at) => at.endsWith("/green.md"));
  await (await bucket()).delete(path);
  await server.update(options);
  await run({ all: true });
  assert.deepEqual(failed, ["Different"]);
  assert.ok((await served()).has("green"));

  const other = await computer(t);
  const id = await files.read("record-id");
  assert.ok(id);
  await other.files.create("record-id", id);
  await other.start()();
  assert.deepEqual(other.failed, ["Different"]);
});

test("nothing is sent without an address, over an open line or without a key", async (t) => {
  const { settings } = await computer(t);
  const { signal } = new AbortController();
  const no = async () => assert.fail("It asked.");
  assert.equal(openServer(settings, {}, no), undefined);
  for (const env of [
    { GROVEMEMORY_SERVER: "http://memory.example", GROVEMEMORY_SERVER_KEY: "x" },
    { GROVEMEMORY_SERVER: "https://memory.example" },
  ])
    await assert.rejects(async () => openServer(settings, env, no)?.ask(signal), {
      name: "SetupError",
    });
});

test("what is erased here goes from the server for good, also after a stop on either side", async (t) => {
  const { files, record, itemsSent, most, sent, failed, start } = await computer(t);
  const items = [...said("red", 1), ...said("blue", 2)];
  await add(record, items);
  const run = start();
  await run();
  await call("add_note", NOTE);
  await run();
  const [note = ""] = [...(await served()).keys()].filter((id) => id.startsWith("note-"));

  await files.create("erased/m-red", ""); // the first step of an erase that was stopped
  most.sent = sent.length + 1;
  await assert.rejects(run({ receive: false }), { name: "NoAnswer" });
  most.sent = Number.POSITIVE_INFINITY;
  await record.erase(note);
  await run({ all: true });
  assert.deepEqual([...(await served()).keys()].sort(), ["blue", "m-blue"]);
  assert.deepEqual((await pathsIn("record/ids/")).length, 2);
  assert.deepEqual(failed, []);

  // A computer whose folder is from before that has it, can't bring it back, and loses it.
  const old = await computer(t);
  const id = await files.read("record-id");
  assert.ok(id);
  await old.files.create("record-id", id);
  await add(old.record, items);
  await old.start()();
  assert.deepEqual(old.itemsSent(), [
    ["items/m-red", 410],
    ["items/red", 410],
  ]);
  assert.deepEqual((await old.record.items()).map(({ id }) => id).sort(), ["blue", "m-blue"]);
  assert.ok(itemsSent().some(([path, status]) => path === "items/m-red" && status === 204));

  // The server finishes what it was stopped in when it starts again.
  await (await bucket()).put("record/erased/m-blue", "");
  await server.update(options);
  await start()({ receive: true });
  assert.deepEqual((await pathsIn("record/erased/")).length, 5);
});

test("a newer bucket item is reported, protected during sync and erased by exact id", async (t) => {
  const { record, start, failed, itemsSent } = await computer(t);
  await add(record, said("green", 1));
  await start()();
  const path = (await pathsIn("record/items/")).find((path) => path.endsWith("/m-green.md"));
  assert.ok(path);
  const files = await bucket();
  const before = await (await files.get(path))?.text();
  assert.ok(before);
  const newer = before.replace("version: 1", "version: 2");
  await files.put(path, newer);
  await server.update(options);
  const run = start();
  await add(record, said("blue", 2));
  const result = await run();
  assert.equal(result.hasFailed, true);
  assert.deepEqual(failed, ["SkippedItem"]);
  assert.equal(await (await (await bucket()).get(path))?.text(), newer);
  assert.deepEqual(itemsSent().slice(-2), [
    ["items/m-blue", 201],
    ["items/blue", 201],
  ]);
  await record.erase("m-green");
  await run({ receive: false });
  assert.equal(await (await bucket()).get(path), null);
});

test("file routes refuse writes outside the list, private reads and deleting keep.txt", async () => {
  const files = await bucket();
  const keep = "control/keep.txt";
  const daily = "daily/2031-04-05.json";
  const remote = "events/2031-04-05/server-123.ndjson";
  await files.put(keep, "oak");
  await files.put(daily, "{}");
  await files.put(remote, "original");
  const request = (method: string, path: string) =>
    server.fetch(`/v1/files/${path}`, {
      method,
      headers: { Authorization: `Bearer ${keyOf("feeder")}` },
      body: method === "PUT" ? "replacement" : undefined,
    });
  // The local stdio server writes a daily file, unlike the remote server.
  for (const source of ["hook", "feeder", "page", "server"]) {
    const path = `events/2031-04-05/${source}.ndjson`;
    assert.equal((await request("PUT", path)).status, 200);
    assert.equal(await (await files.get(path))?.text(), "replacement");
  }
  const snapshot = async () => (await files.list()).objects.map(({ key, etag }) => [key, etag]);
  const before = await snapshot();
  const check = async (method: string, path: string, status: number) => {
    assert.equal((await request(method, path)).status, status, `${method} ${path}`);
    assert.deepEqual(await snapshot(), before);
  };
  await check("PUT", "record/items/2031-04-05/m1.md", 405);
  await check("PUT", "events/2031-04-05/other.ndjson", 405);
  await check("PUT", remote, 405);
  await check("GET", keep, 404);
  await check("GET", daily, 404);
  await check("DELETE", keep, 405);
});

test("spending stays on the computer through full and incremental sync", async (t) => {
  const { record, start, itemsSent } = await computer(t);
  const run = start();
  const bill = {
    kind: "spending" as const,
    saidAt: NOW.toISOString(),
    text: "",
    step: "read",
    did: 1,
    seconds: 1,
    models: [],
  };
  await record.add({ ...bill, id: "bill" });
  await add(record, said("gate", 1));
  await run();
  await record.add({ ...bill, id: "later" });
  await run();
  await run({ all: true });
  assert.deepEqual(itemsSent(), [
    ["items/m-gate", 201],
    ["items/gate", 201],
  ]);
  assert.deepEqual([...(await served()).keys()].sort(), ["gate", "m-gate"]);
  assert.equal((await record.items()).length, 4);
});

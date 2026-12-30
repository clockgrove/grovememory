import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { summaryOf } from "../src/item-summary.ts";
import { type Item, toMarkdown } from "../src/items.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { NoAnswer, ServerError, Sync } from "../src/sync.ts";
import { does, late, said } from "./helpers/items.ts";
import { search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { strays } from "./helpers/strays.ts";

test("sync skips damaged and newer downloads and still receives and sends", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "sync-"));
  t.after(() => rm(settings, { recursive: true }));
  const files = new LocalFolder(settings);
  const record = new MemoryRecord(files, testRedactor(), () => new Date(late.receivedAt));
  await strays(files);
  const note = (id: string): Item => ({
    ...late,
    id,
    kind: "note",
    basis: "inferred",
    session: "a",
    text: "sprout",
  });
  await record.add(note("local"));
  const localCopy = { ...note("shared"), text: "before" };
  await record.add(localCopy);
  const remote = ["broken", "newer", "extra", "good", "shared"].map(note);
  const sent: string[] = [];
  const failed: string[] = [];
  const result = await new Sync().run({
    settings,
    record,
    now: new Date(),
    receive: true,
    all: true,
    stop: new AbortController().signal,
    isAsked: () => false,
    note: async () => {},
    fail: async (error) => {
      assert.ok(error instanceof Error);
      failed.push(error.message);
    },
    ask: async (path, init) => {
      if (path === "/v1/files") return Response.json({});
      if (path === "/v1/items") return Response.json(remote.map(summaryOf));
      if (init) {
        if (path.startsWith("/v1/items/")) {
          assert.doesNotMatch(init.body ?? "", /^version:/m);
          sent.push(path);
        }
        return new Response();
      }
      const item = remote.find((item) => path === `/v1/items/${item.id}`);
      assert.ok(item);
      const body = toMarkdown(item);
      if (item.id === "broken") return new Response("---\nprivate fragment");
      if (item.id === "newer" || item.id === "shared")
        return new Response(body.replace("version: 1", "version: 2"));
      if (item.id === "extra")
        return new Response(body.replace("id: extra", "id: extra\nunknown: private"));
      return new Response(body);
    },
  });
  assert.deepEqual(result, { isNew: true, hasFailed: true });
  assert.deepEqual(await record.items(), [note("good"), note("local"), localCopy]);
  assert.deepEqual(sent, ["/v1/items/local"]);
  assert.deepEqual(failed, [
    "Item broken is unreadable.",
    "Item newer is newer. Restart or update the feeder.",
    "Item extra is newer. Restart or update the feeder.",
    "Item shared is newer. Restart or update the feeder.",
  ]);
});

test("sync stops at the first lost connection after listing", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "sync-"));
  t.after(() => rm(settings, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(settings), testRedactor());
  const remote = ["one", "two"].map((id) =>
    summaryOf({ ...late, id, kind: "note", basis: "inferred", session: "a", text: "leaf" }),
  );
  const requested: string[] = [];
  const failed: unknown[] = [];
  await assert.rejects(
    new Sync().run({
      settings,
      record,
      now: new Date(),
      receive: true,
      all: true,
      stop: new AbortController().signal,
      isAsked: () => false,
      note: async () => {},
      fail: async (error) => {
        failed.push(error);
      },
      ask: async (path) => {
        if (path === "/v1/files") return Response.json({});
        if (path === "/v1/files/control/keep.txt") return new Response();
        if (path === "/v1/items") return Response.json(remote);
        requested.push(path);
        throw new NoAnswer(path, undefined, new Error("offline"));
      },
    }),
    NoAnswer,
  );
  assert.deepEqual(requested, ["/v1/items/one"]);
  assert.deepEqual(failed, []);
});

test("a record id is made once across simultaneous opens and only on a claim", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "sync-"));
  t.after(() => rm(folder, { recursive: true }));
  const open = () => new MemoryRecord(new LocalFolder(folder), testRedactor());
  assert.equal(await open().syncId(), undefined);
  const [a, b] = await Promise.all([open().syncId(true), open().syncId(true)]);
  assert.ok(a);
  assert.equal(b, a);
  assert.equal(await open().syncId(), a);
});

test("a shared GitHub day cannot identify the previous feeder", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "sync-"));
  t.after(() => rm(settings, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(settings), testRedactor());
  const day: Item = {
    ...late,
    id: "github-0123456789abcdef0123456789abcdef-2031-04-04",
    kind: "events",
    project: "shed",
    address: "elm/shed",
    events: [
      {
        what: "issue",
        which: "#1",
        title: "A lamp",
        became: "completed",
        at: "2031-04-04T09:00:00.000Z",
      },
    ],
  };
  await record.add(day);
  const message: Item = { ...late, kind: "message", id: "first", session: "a", text: "green" };
  await record.add({ ...message, id: "second", text: "blue" });
  const requests: string[] = [];
  await assert.rejects(
    new Sync().run({
      settings,
      record,
      now: new Date(),
      receive: true,
      all: true,
      stop: new AbortController().signal,
      isAsked: () => false,
      note: async () => {},
      fail: async (error) => assert.fail(String(error)),
      ask: async (path) => {
        requests.push(path);
        if (path === "/v1/files")
          return Response.json({}, { headers: { "GroveMemory-Record": "unclaimed" } });
        assert.equal(path, "/v1/items");
        return Response.json([summaryOf(day), summaryOf(message)]);
      },
    }),
    /server belongs to another computer/,
  );
  assert.deepEqual(requests, ["/v1/files", "/v1/items"]);
  assert.equal(await record.syncId(), undefined);
});

/** A copy of a record, and a server that answers 410 for a message and two decisions of it. */
async function copyBeside(t: TestContext, recordOf410: (own: string) => string | undefined) {
  const settings = await mkdtemp(join(tmpdir(), "sync-"));
  t.after(() => rm(settings, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(join(settings, "record")), testRedactor());
  for (const { receivedAt: _, ...item } of [
    ...said("red", 1),
    ...said("blue", 2),
    ...said("blue-up", 3, does("again", "blue")),
  ])
    await record.add(item);
  const named = recordOf410((await record.syncId(true)) ?? "");
  const headers = new Headers(named ? { "GroveMemory-Record": named } : {});
  const briefs = join(settings, "briefs");
  await mkdir(briefs);
  const lines = ["red", "blue"].map((id) => ({ text: `Paint it ${id}.`, ids: [id] }));
  await writeFile(join(briefs, "a.json"), JSON.stringify({ by: "w", lines, asSaid: [] }));
  const usage = new LocalFolder(join(settings, "usage"));
  await usage.create("searches/one", "red paint");
  const indexed: string[][] = [];
  const failed: unknown[] = [];
  await new Sync().run({
    ...{ settings, record, usage, briefs, now: new Date(), receive: true, all: true },
    ...{ stop: new AbortController().signal, isAsked: () => false, note: async () => {} },
    search: async () => ({
      ...search,
      erase: async (items) => indexed.push(items.map(({ id }) => id).sort()) > 0,
    }),
    fail: async (error) => void failed.push((error as ServerError).statusCode),
    ask: async (path) => {
      if (path === "/v1/files") return Response.json({});
      if (path === "/v1/items") return Response.json([]);
      if (["m-red", "red", "blue-up"].some((id) => path === `/v1/items/${id}`))
        throw new ServerError({ status: 410, headers });
      return new Response();
    },
  });
  const brief: { lines: { ids: string[] }[] } = JSON.parse(
    await readFile(join(briefs, "a.json"), "utf8"),
  );
  return {
    ...{ failed, indexed },
    items: (await record.items()).map(({ id }) => id).sort(),
    erased: (await record.erased()).sort(),
    lines: brief.lines.map(({ ids }) => ids[0]),
    searches: await usage.list("searches"),
  };
}

test("a copy of the record loses what its own server has erased, with all that was made from it", async (t) => {
  // What goes is what was erased: the message of a decision that was erased by itself stays.
  const items = ["blue", "m-blue", "m-blue-up"];
  assert.deepEqual(await copyBeside(t, (own) => own), {
    ...{ items, indexed: [items], erased: ["blue-up", "m-red", "red"] },
    ...{ failed: [], lines: ["blue"], searches: [] },
  });
});

for (const [which, id] of [
  ["no record", undefined],
  ["another record", "4f0f3c1e-8a52-4b0e-9d1c-2f6f0a7b9c3d"],
  ["an unclaimed server", "unclaimed"],
] as const)
  test(`a 410 that names ${which} erases nothing and is reported`, async (t) => {
    assert.deepEqual(await copyBeside(t, () => id), {
      ...{ items: ["blue", "blue-up", "m-blue", "m-blue-up", "m-red", "red"], indexed: [] },
      ...{ erased: [], failed: [410, 410, 410], lines: ["red", "blue"] },
      searches: ["searches/one"],
    });
  });

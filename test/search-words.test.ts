import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DaySpending } from "../src/spending.ts";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { RERANKER_MANIFEST, TEXT_MANIFEST, ScriptedEmbedder } from "@clockgrove/groveindex";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { erase } from "../src/erase.ts";
import { createServer, type Search } from "../src/mcp.ts";
import type { Models } from "../src/models.ts";
import { openRedactor } from "../src/open.ts";
import { MemoryRecord } from "../src/record.ts";
import { openSearch } from "../src/search.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

const query = "find Marisol at 12 Elm Row, secret: Quince7orchard";
const items = [...said("green", 1), ...said("blue", 2)];
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "words-"));
  t.after(() => rm(dir, { recursive: true }));
  const storage = new LocalFolder(join(dir, "usage"));
  const usage = new Usage(storage, "server");
  const record = new MemoryRecord(new LocalFolder(join(dir, "record")), testRedactor());
  for (const { receivedAt: _, ...item } of items) await record.add(item);
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(dir, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  t.after(() => index.close());
  const call = async (
    save?: (id: string, words: string, at: string) => Promise<void>,
    search: Search = index,
  ) => {
    const [near, far] = InMemoryTransport.createLinkedPair();
    const server = createServer({ record, search, usage, session: "gate-1", saveWords: save });
    await server.connect(far);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(near);
    const answer = await client.callTool({
      name: "search_memory",
      arguments: { query },
      _meta: { "claudecode/toolUseId": "call-1" },
    });
    await client.close();
    assert.ok(!answer.isError);
    return answer;
  };
  const event = async () => {
    const found = (await usage.events()).events.find((e) => e.kind === "searched");
    assert.ok(found);
    return found;
  };
  return { dir, storage, usage, record, index, call, event };
}

test("ordered scores keep each GroveIndex result with its id and configured model", async (t) => {
  const { call, event, index } = await setup(t);
  const hits = await index.search(items, query, { scores: true });
  assert.equal(hits.length, items.length);
  assert.ok(hits.every((hit) => Number.isFinite(hit.score)));
  await call(undefined, {
    search: async () => [
      { item: { id: "blue" }, score: -0.125 },
      { item: { id: "green" }, score: 0.94 },
    ],
  });
  const e = await event();
  assert.deepEqual(e.hits, ["blue", "green"]);
  assert.deepEqual(e.scores, [-0.125, 0.94]);
  assert.equal(e.model, [TEXT_MANIFEST.id, RERANKER_MANIFEST.id].join("/").toLowerCase());
});

test("Activity counts the grouped answer and keeps the scores of the original hits", async (t) => {
  const { call, event } = await setup(t);
  await call(undefined, {
    search: async () => [
      { item: { id: "m-blue" }, score: 0.8 },
      { item: { id: "blue" }, score: 0.6 },
      { item: { id: "m-green" }, score: 0.4, keywordOnly: true },
    ],
  });
  const e = await event();
  assert.deepEqual(e.hits, ["m-blue", "blue", "m-green"]);
  const { deliveries } = await import("../src/activity-feed.ts");
  const [row] = deliveries([e]);
  assert.deepEqual(row?.ids, ["blue", "m-green", "green"]);
  assert.deepEqual(row?.scores, [0.6, 0.4, null]);
  assert.deepEqual(row?.keywordOnly, [1]);
});

test("session attribution includes the tool call", async (t) => {
  const { call, event } = await setup(t);
  await call();
  assert.partialDeepStrictEqual(await event(), { session: "gate-1", call: "call-1" });
});

test("legacy search events still read", async (t) => {
  const { storage, usage } = await setup(t);
  const old = {
    kind: "searched",
    source: "server",
    v: 1,
    at: "2031-04-01T10:00:00.000Z",
    characters: 5,
    hits: ["blue"],
  };
  await storage.append("events/2031-04-01/server.ndjson", JSON.stringify(old) + "\n");
  assert.deepEqual(await usage.events(), { events: [old], damaged: [] });
});

async function saved(t: TestContext) {
  const state = await setup(t);
  const { saveWords } = await import("../src/search-words.ts");
  const { dir, storage, call, event } = state;
  const asked: string[] = [];
  const models = {
    answer: async (_: string, { prompt }: { prompt: string }) => {
      asked.push("find");
      assert.doesNotMatch(prompt, /Quince7orchard/);
      return { found: ["Marisol", "12 Elm Row"] };
    },
    choose: async (_: string, { question }: { question: string }) => {
      asked.push("filter");
      return {
        choice: question.includes("Marisol") ? "private_person" : "private_address",
        confidence: 1,
      };
    },
  } as unknown as Models;
  const redactor = openRedactor({ GROVEMEMORY_CONFIG_DIR: join(dir, "settings") }, models);
  let saving: Promise<void> | undefined;
  await call(
    (search, words, at) =>
      (saving = saveWords(storage, redactor, JSON.stringify({ search, words, at }))),
  );
  assert.ok(saving);
  await saving;
  const e = await event();
  assert.ok(e.search);
  assert.ok(e.hits.length);
  assert.equal(e.scores?.length, e.hits.length);
  assert.ok(e.scores?.every(Number.isFinite));
  return { ...state, asked, path: "searches/" + e.search };
}

test("private words survive only after full redaction", async (t) => {
  const { dir, storage, path } = await saved(t);
  assert.match(
    (await storage.read(path)) ?? "",
    /^find \[person:\w+\] at \[address:\w+\], secret: \[secret:\w+\]$/,
  );
  assert.equal((await stat(join(dir, "usage", path))).mode & 0o777, 0o600);
  for (const f of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (f.isFile())
      assert.doesNotMatch(
        await readFile(join(f.parentPath, f.name), "utf8"),
        /Marisol|12 Elm Row|Quince7orchard/,
        f.name,
      );
  }
});

test("redaction alone asks models", async (t) => {
  assert.deepEqual((await saved(t)).asked, ["find", "filter", "filter"]);
});

test("erase words with message text and leave only event metadata", async (t) => {
  const { record, storage, event, path } = await saved(t);
  const e = await event();
  assert.ok(await storage.read(path));
  await erase(record, "m-green", { usage: storage });
  assert.equal(await storage.read(path), undefined);
  assert.deepEqual(await event(), e);
  for (const file of await storage.list("events"))
    assert.doesNotMatch((await storage.read(file)) ?? "", /find|person:|address:|secret:/);
});

test("redaction unavailable leaves no words and gives the same answer", async (t) => {
  const { call, storage } = await setup(t);
  const { saveWords } = await import("../src/search-words.ts");
  const expected = await call();
  const redactor = testRedactor({
    names: async () => {
      throw new Error("unavailable");
    },
  });
  let failed: Promise<void> | undefined;
  const answer = await call(
    (search, words, at) =>
      (failed = saveWords(storage, redactor, JSON.stringify({ search, words, at }))),
  );
  assert.ok(failed);
  await assert.rejects(failed, /unavailable/);
  assert.deepEqual(answer, expected);
  assert.deepEqual(await storage.list("searches"), []);
});

test("independent answer while the private store waits and fails", async (t) => {
  const { call, storage, dir } = await setup(t);
  const { saveWords } = await import("../src/search-words.ts");
  const expected = await call();
  await writeFile(join(dir, "usage", "searches"), "closed");
  const gate = Promise.withResolvers<void>();
  const redactor = testRedactor({
    names: async () => {
      await gate.promise;
      return [];
    },
  });
  let failed: Promise<void> | undefined;
  const answer = await call(
    (search, words, at) =>
      (failed = saveWords(storage, redactor, JSON.stringify({ search, words, at }))),
  );
  assert.ok(failed);
  assert.deepEqual(answer, expected);
  gate.resolve();
  await assert.rejects(failed, { code: "EEXIST" });
});

test("raw similarity survives the real index even for a poor first match", async (t) => {
  const { call, event } = await setup(t);
  await call();
  const e = await event();
  const embedder = new ScriptedEmbedder(64);
  const [q] = await embedder.embedTexts([query]);
  assert.ok(q);
  assert.equal(e.hits.length, items.length);
  assert.equal(e.scores?.length, items.length);
  for (const [i, id] of e.hits.entries()) {
    const [v] = await embedder.embedTexts([id.replace(/^m-/, "")]);
    assert.ok(v);
    const cosine = q.reduce((sum, x, j) => sum + x * v[j]!, 0);
    assert.ok(
      Math.abs(e.scores![i]! - cosine) < 1e-6,
      JSON.stringify({ id, cosine, actual: e.scores![i] }),
    );
  }
});

test("local erasure during redaction wins even with a fast server clock", async (t) => {
  const { storage } = await setup(t);
  const { saveWords, eraseWords } = await import("../src/search-words.ts");
  const redactor = testRedactor({
    names: async () => {
      await eraseWords(storage);
      return [];
    },
  });
  await saveWords(
    storage,
    redactor,
    JSON.stringify({
      search: crypto.randomUUID(),
      at: "2099-01-01T00:00:00.000Z",
      words: "garden gate",
    }),
  );
  assert.deepEqual(await storage.list("searches"), []);
});

test("stdio pipe saves redacted words past the daily reading limit", async (t) => {
  const { dir, storage } = await setup(t);
  const settings = join(dir, "settings");
  const spending = await DaySpending.publish(settings, 1);
  spending.add(1);
  const search = crypto.randomUUID();
  const provider = `globalThis.fetch = async () => Response.json({
    id: "1", model: "m",
    choices: [{index:0, finish_reason:"stop", message:{role:"assistant",content:'{"found":[]}'}}],
    usage:{prompt_tokens:1, completion_tokens:1, total_tokens:2, cost:0.5}
  });`;
  // The caller exits immediately. Its child gets the provider stub and settings by inheritance.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { passWords } from "./src/search-words.ts";
    await passWords("${search}", "hinges, secret: Quince7orchard", new Date().toISOString());
  `,
    ],
    {
      env: {
        NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(provider),
        OPENROUTER_API_KEY: "invented",
        GROVEMEMORY_CONFIG_DIR: settings,
        GROVEMEMORY_USAGE_DIR: join(dir, "usage"),
      },
    },
  );
  await t.waitFor(
    async () =>
      assert.match(
        (await storage.read("searches/" + search)) ?? "",
        /^hinges, secret: \[secret:\w+\]$/,
      ),
    { timeout: 20_000 },
  );
});

test("Activity requests only saved redacted words and loses them on erasure", async (t) => {
  const { storage, path } = await saved(t);
  const { requestedWords, eraseWords } = await import("../src/search-words.ts");
  const request = crypto.randomUUID();
  const ids = [path.slice("searches/".length), crypto.randomUUID()];
  const read = () => requestedWords(storage, JSON.stringify({ request, ids }));
  const words = await storage.read(path);
  assert.ok(words);
  assert.equal(await read(), JSON.stringify({ request, words: [words, null] }));
  await assert.rejects(requestedWords(storage, JSON.stringify({ request, ids: ["../other"] })));
  const long = crypto.randomUUID();
  await storage.create("searches/" + long, "green".repeat(101));
  assert.equal(
    await requestedWords(storage, JSON.stringify({ request, ids: [long] })),
    JSON.stringify({ request, words: ["green".repeat(100)] }),
  );
  await eraseWords(storage);
  assert.equal(await read(), JSON.stringify({ request, words: [null, null] }));
});

test("Activity excludes hits beyond the search response page", async (t) => {
  const { call, event, record, usage } = await setup(t);
  for (const id of ["first", "second"]) {
    for (const { receivedAt: _, ...item } of said(id, 3, { text: id + " orchard".repeat(2100) }))
      await record.add(item);
  }
  const result = await call(undefined, {
    search: async () => [
      { item: { id: "first" }, score: 0.9 },
      { item: { id: "second" }, score: 0.3, keywordOnly: true },
    ],
  });
  const answer = JSON.stringify(result.content);
  assert.match(answer, /Found 2, best first\. Shown here: 1\./);
  assert.match(answer, /first orchard/);
  assert.doesNotMatch(answer, /second orchard/);
  assert.deepEqual((await event()).hits, ["first", "second"]);
  const { deliveries } = await import("../src/activity-feed.ts");
  const rows = deliveries((await usage.events()).events);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.ids, ["first"]);
  assert.deepEqual(rows[0]?.scores, [0.9]);
  assert.deepEqual(rows[0]?.keywordOnly, []);
});

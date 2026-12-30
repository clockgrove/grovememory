import assert from "node:assert/strict";
import { appendFile, mkdir, rename, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ScriptedEmbedder } from "@clockgrove/groveindex";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { keptBriefs } from "../src/brief.ts";
import { Checker } from "../src/check.ts";
import { connect, switches } from "../src/connect.ts";
import { erase } from "../src/erase.ts";
import { saveExtracts } from "../src/extracts.ts";
import { DaySpending, feed } from "../src/feed.ts";
import { holding } from "../src/holding.ts";
import { look } from "../src/hook.ts";
import { createServer } from "../src/mcp.ts";
import { createPageData } from "../src/page-data.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { openSearch } from "../src/search.ts";
import { ServedRecord } from "../src/served-record.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { day, said } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

const session = "gate";
const assistant = (n: number, ...content: object[]) => ({
  type: "assistant",
  sessionId: session,
  timestamp: day(n),
  message: { content },
});
const words = (text: string) => ({ type: "text", text });
const marker = "orchid-lantern";
async function example(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "extract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = new LocalFolder(join(root, "record"));
  const models: string[] = [];
  const record = new MemoryRecord(
    files,
    testRedactor({
      remove: ["hawthorn"],
      names: async (text) => {
        models.push(text);
        return [];
      },
    }),
  );
  for (const id of ["oak", "elm", "pine"])
    for (const item of said(id, 1, { applies: "everywhere" })) await record.add(item);
  models.length = 0;
  const usage = new Usage(new LocalFolder(join(root, "usage")), "hook");
  const told = {
    kind: "told",
    session,
    on: "SessionStart",
    left: 0,
    characters: 1,
    messages: [],
  } as const;
  await usage.add(
    { ...told, at: day(2), messages: ["m-elm"], decisions: ["oak"] },
    {
      ...told,
      at: day(3),
      messages: [],
      draws: ["pine", "elm"].map((decision) => ({
        decision,
        holdBack: decision === "pine",
        chance: 0.5,
        eligible: true,
        cost: "unjudged" as const,
      })),
    },
    {
      kind: "served",
      session,
      at: day(6),
      tool: "what_holds",
      decisions: ["elm"],
      others: [],
      ms: 5,
      characters: 3,
    },
  );
  await connect(root, session, true);
  const local = await switches(root);
  const log = join(root, "gate.jsonl");
  const rows = [
    assistant(1, words("too early")),
    assistant(4, words(marker + " password: Quince7orchard"), {
      type: "thinking",
      thinking: "invisible",
    }),
    assistant(
      5,
      {
        type: "tool_use",
        name: "Write",
        input: { file_path: "hawthorn.ts", content: "file payload" },
      },
      {
        type: "tool_use",
        name: "Bash",
        input: { description: "password: Plum6orchard", command: "command payload" },
      },
    ),
    { ...assistant(5, words("sidechain")), isSidechain: true },
    { ...assistant(5, { type: "tool_result", content: "tool payload" }), type: "user" },
    assistant(7, words("later " + "x".repeat(5000))),
  ];
  await writeFile(log, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  const run = () =>
    saveExtracts(record, usage, [root], root, local.allows, new AbortController().signal);
  const extracts = async () =>
    (await record.items())
      .filter((item) => item.kind === "extract")
      .sort((a, b) => a.saidAt.localeCompare(b.saidAt));
  return { record, files, root, run, extracts, local, models, log, usage };
}

test("capture combines deliveries, keeps assistant actions and redacts before disk", async (t) => {
  const { run, extracts, files, models, record } = await example(t);
  await run();
  await run();
  const saved = await extracts();
  assert.equal(saved.length, 2);
  const [first, last] = saved;
  assert.ok(first && last);
  assert.deepEqual(
    [first.session, first.saidAt, first.until, first.decisions, first.messages],
    [session, day(4), day(5), ["oak", "pine"], ["m-elm", "m-oak", "m-pine"]],
  );
  assert.match(
    first.text,
    /^orchid-lantern password: \[secret:\w+\]\nTool Write — \[private:\w+\]\.ts\nTool Bash — password: \[secret:\w+\]$/,
  );
  assert.deepEqual(
    [last.saidAt, last.until, last.decisions, last.messages, last.text],
    [day(7), day(7), ["elm"], ["m-elm"], "later " + "x".repeat(3994)],
  );
  for (const path of await files.list("items"))
    assert.doesNotMatch((await files.read(path)) ?? "", /Quince7|Plum6|hawthorn|payload/);
  assert.equal(models.length, 2);
  assert.match(models[0] ?? "", /orchid-lantern/);
  assert.doesNotMatch(JSON.stringify(models), /Quince7|Plum6|hawthorn|payload/);
  models.length = 0;
  await record.redo([]);
  assert.ok(models.some((text) => text.includes(marker)));
});

test("capture waits for a final stretch and successful name and address detection", async (t) => {
  const { files, root, local, log, extracts } = await example(t);
  const calls: string[] = [];
  const record = new MemoryRecord(
    files,
    testRedactor({
      finder: {
        async find(text) {
          calls.push(text);
          return ["Lindenberry", "17 Orchard Lane"];
        },
        async filter(_, found) {
          if (calls.length === 1) throw new Error("filter unavailable");
          assert.deepEqual(found, ["Lindenberry", "17 Orchard Lane"]);
          return [
            { type: "person", value: "Lindenberry" },
            { type: "address", value: "17 Orchard Lane" },
          ];
        },
      },
    }),
  );
  const usage = new Usage(new LocalFolder(join(root, "usage")), "hook");
  const scan = (n: number) =>
    saveExtracts(
      record,
      usage,
      [root],
      root,
      local.allows,
      new AbortController().signal,
      "",
      Date.parse(day(n)),
    );
  await writeFile(log, JSON.stringify(assistant(7, words("Lindenberry said Plum6orchard"))) + "\n");
  await scan(7);
  assert.deepEqual(calls, []);
  await appendFile(
    log,
    JSON.stringify(
      assistant(8, {
        type: "tool_use",
        name: "Bash",
        input: { description: "17 Orchard Lane password: Plum6orchard " + "a ".repeat(100) },
      }),
    ) + "\n",
  );
  await assert.rejects(scan(9), /filter unavailable/);
  assert.deepEqual(await extracts(), []);
  await scan(10);
  await scan(11);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
  assert.doesNotMatch(JSON.stringify(calls), /Plum6/);
  const saved = await extracts();
  assert.equal(saved.length, 1);
  assert.match(
    saved[0]?.text ?? "",
    /^\[person:\w+\] said \[secret:\w+\]\nTool Bash — \[address:\w+\]/,
  );
  for (const path of await files.list("items"))
    assert.doesNotMatch((await files.read(path)) ?? "", /Lindenberry|Orchard Lane|Plum6/);
});

test("switches changed during name detection prevent a write", async (t) => {
  const { files, root, local, usage, extracts } = await example(t);
  const record = new MemoryRecord(
    files,
    testRedactor({
      names: async () => {
        await writeFile(join(root, "off"), "");
        return [];
      },
    }),
  );
  await saveExtracts(record, usage, [root], root, local.allows, new AbortController().signal);
  assert.deepEqual(await extracts(), []);
});

test("switches prevent collection globally, when disconnected and across closed intervals", async (t) => {
  const { root, local, run, extracts } = await example(t);
  const off = join(root, "off");
  await writeFile(off, "");
  await run();
  await rm(off);
  await connect(root, session, false);
  await run();
  await connect(root, session, true);
  await local.apply([{ id: session, revision: "one", on: false }], Date.parse(day(4)));
  await run();
  assert.deepEqual(await extracts(), []);
  await local.apply([{ id: session, revision: "two", on: true }], Date.parse(day(6)));
  await run();
  assert.deepEqual(
    (await extracts()).map((one) => one.saidAt),
    [day(7)],
  );
});

test("erasure follows decisions and messages locally and on the server", async (t) => {
  const { root, record, run, extracts } = await example(t);
  await run();
  const [first, last] = await extracts();
  assert.ok(first && last);
  const server = await ServedRecord.open(
    new LocalFolder(join(root, "server")),
    new Checker(),
    async () => {},
    () => () => {},
  );
  for (const item of await record.items()) await server.put(item);
  assert.equal((await server.get(first.id))?.text, first.text);
  await erase(record, "oak");
  await server.erase("pine");
  await run();
  assert.deepEqual(await extracts(), [last]);
  assert.equal(await server.get(first.id), undefined);
  assert.equal(await server.put({ ...first, id: "new-extract" }), "erased");
  await erase(record, "m-elm");
  await server.erase("m-elm");
  await run();
  assert.deepEqual(await extracts(), []);
  assert.equal(await server.get(last.id), undefined);
});

test("privacy keeps extracts out of hook, search, tool answers and page data", async (t) => {
  const { root, run, record, extracts, models, log } = await example(t);
  await run();
  assert.ok((await extracts())[0]?.text.includes(marker));
  models.length = 0; // Only the redactor may have read extracts.
  await rm(log);
  const ready = new Ready(root);
  await ready.make(record);
  const news = await look(
    { session_id: "other", hook_event_name: "SessionStart", source: "startup" },
    [],
    root,
    async () => testRedactor(),
    { openHolding: async () => holding(ready, keptBriefs({})) },
  );
  assert.ok(news?.decisions.includes("oak"));
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(root, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  t.after(() => index.close());
  const hits = await index.search(await record.items(), marker);
  assert.deepEqual(hits.map((hit) => hit.item.id).sort(), [
    "elm",
    "m-elm",
    "m-oak",
    "m-pine",
    "oak",
    "pine",
  ]);
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, search: index }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  const tools = [];
  for (const name of ["what_holds", "search_memory"]) {
    const result = await client.callTool({
      name,
      arguments: name === "search_memory" ? { query: "oak" } : {},
    });
    assert.ok(!result.isError);
    assert.match(JSON.stringify(result), /oak/);
    tools.push(result);
  }
  const page = createPageData({
    record,
    days: async () => [],
    isOn: async () => true,
    heard: async () => undefined,
    turn: async () => {},
  });
  const decisions = await page.decisions();
  assert.match(JSON.stringify(decisions), /oak/);
  const views = [
    decisions,
    await page.decision({ id: "oak" }),
    await page.overview({ range: "2d" }),
    await page.activity({ range: "2d", show: "all" }),
    await page.settings(),
  ];
  assert.doesNotMatch(
    JSON.stringify([news, tools, views, models]),
    /orchid-lantern|Tool Write|xxxx/,
  );
});

test("feeder saves a draw alone in the background even with no model budget left", async (t) => {
  const { root, files, log, extracts } = await example(t);
  const usage = new Usage(new LocalFolder(join(root, "draw-only")), "hook");
  const logs = join(root, "logs");
  await mkdir(logs);
  await rename(log, join(logs, "gate.jsonl"));
  await usage.add({
    kind: "told",
    session,
    at: day(8),
    on: "SessionStart",
    messages: [],
    characters: 0,
    left: 0,
    draws: [{ decision: "oak", eligible: true, holdBack: true, chance: 0.5, cost: "unjudged" }],
  });
  const row = assistant(
    9,
    { type: "tool_use", name: "Bash", input: { command: "node run.js" } },
    { type: "tool_use", name: "Read", input: { file_path: "a".repeat(155) + " hawthorn" } },
    words("x".repeat(3805) + " hawthorn"),
  );
  await writeFile(join(logs, "gate.jsonl"), JSON.stringify(row) + "\n");
  const stop = new AbortController();
  const record = new MemoryRecord(
    files,
    testRedactor({ remove: ["hawthorn"] }),
    undefined,
    undefined,
    (item) => (written) => {
      if (written && item.kind === "extract") stop.abort();
    },
  );
  new DaySpending(root).add(2);
  await feed(
    {
      folders: [logs],
      settings: root,
      mostUsd: 1,
      usage,
      openRecord: () => record,
      openModels: async () => scripted({ writes: {} }).models,
      openSearch: async () => search,
      nowCalled: async () => undefined,
    },
    AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]),
  );
  const saved = await extracts();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0]?.decisions, ["oak"]);
  assert.match(saved[0]?.text ?? "", /^Tool Bash — node\nTool Read — a{155} \[pri/);
  assert.equal(saved[0]?.text.length, 4000);
  assert.doesNotMatch(saved[0]?.text ?? "", /haw/);
});

async function searched(t: TestContext, mixed: boolean) {
  const { root, record, local, log, extracts } = await example(t);
  const [message] = said("wet", 1);
  assert.ok(message);
  await record.add(message);
  const usage = new Usage(new LocalFolder(join(root, "tools")), "hook");
  const hits = mixed ? ["m-wet", "oak"] : ["m-wet"];
  const index = { search: async () => hits.map((id) => ({ item: { id } })) };
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, search: index, usage }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  const result = await client.callTool({
    name: "search_memory",
    arguments: { query: "wet" },
    _meta: { "claudecode/toolUseId": "lookup" },
  });
  assert.match(JSON.stringify(result), /MESSAGE.*wet/);
  const rows = [
    {
      ...assistant(1, { type: "tool_use", name: "search_memory", id: "lookup" }),
      timestamp: "2020-01-01T00:00:00.000Z",
    },
    assistant(2, words("wet " + "x".repeat(4000))),
  ];
  await writeFile(log, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  const scan = () =>
    saveExtracts(record, usage, [root], root, local.allows, new AbortController().signal);
  await scan();
  return { record, extracts, scan };
}

test("message-only search starts an extract from the tool call", async (t) => {
  const { extracts } = await searched(t, false);
  const saved = await extracts();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0]?.messages, ["m-wet"]);
  assert.deepEqual(saved[0]?.decisions, []);
});

test("mixed search erasure follows the message alongside the decision", async (t) => {
  const { record, extracts, scan } = await searched(t, true);
  const [item] = await extracts();
  assert.deepEqual(item?.decisions, ["oak"]);
  await erase(record, "m-wet");
  await scan();
  assert.deepEqual(await extracts(), []);
});

test("one refusal leaves later logs eligible for capture", async (t) => {
  const { files, root, local, usage, extracts } = await example(t);
  const record = new MemoryRecord(
    files,
    testRedactor({
      names: async (text) => {
        if (text.includes(marker)) throw new Error("refused");
        return [];
      },
    }),
  );
  await connect(root, "yard", true);
  await usage.add({
    kind: "served",
    session: "yard",
    at: day(2),
    tool: "what_holds",
    decisions: ["oak"],
    others: [],
    ms: 1,
    characters: 1,
  });
  await writeFile(
    join(root, "yard.jsonl"),
    JSON.stringify({ ...assistant(3, words("yard " + "x".repeat(4000))), sessionId: "yard" }) +
      "\n",
  );
  await assert.rejects(
    saveExtracts(record, usage, [root], root, local.allows, new AbortController().signal),
    /refused/,
  );
  assert.deepEqual(
    (await extracts()).map((item) => item.session),
    ["yard", session],
  );
});

test("late delivery cannot duplicate part of a saved stretch", async (t) => {
  const { run, extracts, usage } = await example(t);
  await run();
  const before = await extracts();
  await usage.add({
    kind: "served",
    session,
    at: day(4).replace("09:", "12:"),
    tool: "what_holds",
    decisions: ["elm"],
    others: [],
    ms: 1,
    characters: 1,
  });
  await run();
  assert.deepEqual(await extracts(), before);
});

test("oversized restoration counts as one redo failure", async (t) => {
  const { files, record } = await example(t);
  const email = "support-for-the-orchard@example.org";
  const [placeholder] = await testRedactor().redact([email]);
  assert.ok(placeholder && placeholder.length < email.length);
  const item = {
    kind: "extract" as const,
    session,
    decisions: [],
    messages: [],
    saidAt: day(1),
    until: day(2),
  };
  await record.add({ ...item, id: "long", text: placeholder.padEnd(4000, "x") });
  await record.add({ ...item, id: "short", text: "marigold" });
  const after = testRedactor({ keep: [email], remove: ["marigold"] });
  await after.redact([email]);
  const reader = new MemoryRecord(files, after);
  assert.deepEqual(await reader.redo([]), { changed: 1, failures: { ZodError: 1 } });
  assert.match((await reader.get("short"))?.text ?? "", /^\[private:/);
});

test("server cache omits extracts while sync and direct reads keep them", async (t) => {
  const { root, run, extracts } = await example(t);
  await run();
  const [first] = await extracts();
  assert.ok(first);
  const server = await ServedRecord.open(
    new LocalFolder(join(root, "remote")),
    new Checker(),
    async () => {},
    () => () => {},
  );
  await server.put(first);
  assert.deepEqual(await server.items(), []);
  assert.equal((await server.get(first.id))?.text, first.text);
  assert.deepEqual(
    (await server.summaries("")).map((item) => item.id),
    [first.id],
  );
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { decisionIds } from "../src/answers.ts";
import { findIds, shortIds } from "../src/ids.ts";
import type { Item } from "../src/items.ts";
import { createServer, type Search } from "../src/mcp.ts";
import { outagesOf } from "../src/outages.ts";
import { MemoryRecord, type NewItem } from "../src/record.ts";
import { openSearch } from "../src/search.ts";
import { ScriptedEmbedder } from "@clockgrove/groveindex";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { checkCrowded, crowded } from "./helpers/crowded.ts";
import { day, does, retract, said, shown } from "./helpers/items.ts";
import { recordOf } from "./helpers/record.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { strays } from "./helpers/strays.ts";

let clock: number;
let record: MemoryRecord;
let dir: string;
beforeEach(async (t) => {
  dir = await mkdtemp(join(tmpdir(), "mcp-"));
  (t as TestContext).after(() => rm(dir, { recursive: true }));
  clock = Date.parse("2031-06-01");
  record = new MemoryRecord(new LocalFolder(dir), testRedactor(), () => new Date(clock++));
});

/** Adds items, each received a moment after the one before. */
const add = async (...items: Item[]) => {
  for (const { receivedAt: _, ...item } of items) await record.add(item);
};
const say = (...one: Parameters<typeof said>) => add(...said(...one));
const until = (event: string) => ({ lasts: "until", until: event }) as const;

type Data = {
  entries: { id: string; change: string | undefined; text: string }[];
  view: string | undefined;
  total: number;
  pages: number;
  cursor: string;
  next: object | undefined;
  others: string[];
  /** The numbers its head gives, by the word they stand under. */
  left: Record<string, number>;
};

async function connect(search?: Search, own?: string, zone = "UTC", session?: string) {
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, search, own, session, timeZone: () => zone }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as [{ text: string }];
    // No tool gives a structured result: a client that gets one hands its model only that.
    assert.equal(result.structuredContent, undefined);
    return { text, failed: result.isError === true, data: await read(text) };
  };
}

/** What an answer says, read from its text: each entry with the whole id of its decision. */
async function read(text: string): Promise<Data> {
  const all = decisionIds(await record.items());
  const [head = "", ...blocks] = text.split("\n\n");
  const next = /^NOT COMPLETE\. Next page: call again with (.*)$/m.exec(head)?.[1];
  const lines = [...text.matchAll(/^\[(\S+)\] \d{4}-\d\d-\d\d.*$/gm)];
  const entries = lines.length
    ? lines.map(([text, id = ""]) => ({ id, text }))
    : blocks.map((text) => ({
        // What holds in its place stands before it.
        id: /\[(\S+?)\]/.exec(text.replace(/^NOW .*\n/m, ""))?.[1] ?? "",
        text,
      }));
  const said = { "NOT DECIDED": "leaning", "LEFT OUT AS STALE": "stale" } as Record<string, string>;
  const left = [...head.matchAll(/^([A-Z ]+): (\d+)(?= that|, which)/gm)].map(
    ([, name = "", n]) => [said[name] ?? (name.endsWith("UNSURE") ? "unsure" : "once"), Number(n)],
  );
  return {
    entries: entries.map(({ id, text }) => ({
      ...{ id: findIds(all, id).join() || id, text },
      change: /^CHANGE to .*?: ([a-z ]+) \(/.exec(text)?.[1],
    })),
    view: /^View: the project (\S+)\./m.exec(head)?.[1],
    total: Number(/: (\d+) in all\./.exec(head)?.[1] ?? 0),
    pages: Number(/Page \d+ of (\d+)/.exec(head)?.[1] ?? 0),
    cursor: /^Cursor: (.*)$/m.exec(head)?.[1] ?? "",
    next: next ? JSON.parse(next) : undefined,
    others: /about other projects only \((.*?)\)\./.exec(head)?.[1]?.split(", ") ?? [],
    left: Object.fromEntries(left),
  };
}
const ids = (data: Data) => data.entries.map(({ id }) => id);
const changes = (data: Data) => data.entries.map(({ id, change }) => `${id} ${change}`);

test("every tool answers with text alone", async () => {
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map(({ name, outputSchema }) => [name, outputSchema]),
    ["what_holds", "what_changed", "statement_history", "search_memory", "add_note"].map((name) => [
      name,
      undefined,
    ]),
  );
  const note = { text: "It sticks.", basis: "inferred", session: "b" };
  const saved = await client.callTool({ name: "add_note", arguments: note });
  assert.deepEqual(Object.keys(saved), ["content"]);
});

test("history names the ending decision under by without NOW", async () => {
  await say("bell", 1, { text: "Ring the bell." });
  await say("quiet", 2, { text: "Keep the hall quiet.", ...does("ends", "bell", "yes") });
  const call = await connect();
  assert.deepEqual(ids((await call("what_holds")).data), ["quiet"]);
  const { entries } = (await call("statement_history", { id: "bell" })).data;
  assert.deepEqual(
    entries[0]?.text.split("\n").filter((line) => /^(NOW | {2}by )/.test(line)),
    ["  by [quiet] 2031-04-02 > Keep the hall quiet."],
  );
});

test("search names the ending of a repeated decision without NOW", async () => {
  await say("bell", 1, { text: "Ring the bell." });
  await say("bell2", 2, { text: "Ring it again.", ...does("again", "bell", "yes") });
  await say("quiet", 3, { text: "Keep the hall quiet.", ...does("ends", "bell", "yes") });
  for (const id of ["bell2", "m-bell2"]) {
    const call = await connect({ search: async () => [{ item: { id } }] });
    const { text } = await call("search_memory", { query: "bell" });
    assert.match(text, /SAID AGAIN, NO LONGER HOLDS/);
    assert.match(text, /ended by \[quiet\] 2031-04-03 > Keep the hall quiet\.$/m);
    assert.doesNotMatch(text, /^NOW |go by the earlier decision/m);
    if (id === "bell2") assert.match(text, /by \[bell\] 2031-04-01 > Ring the bell\.$/m);
  }
  const call = await connect();
  const { text } = await call("statement_history", { id: "bell2", format: "aidr" });
  assert.match(text, /SAID AGAIN, NO LONGER HOLDS/);
  assert.match(text, /-quiet\.md\) ended the earlier decision/);
});

test("history shows NOW for a replacement and a repeat", async () => {
  await say("red", 1, { text: "Paint it red." });
  await say("gold", 2, { text: "Paint it gold.", ...does("replaces", "red", "yes") });
  await say("same", 3, { text: "Keep it gold.", ...does("again", "gold", "yes") });
  const call = await connect();
  for (const id of ["red", "same"]) {
    const { entries } = (await call("statement_history", { id })).data;
    assert.equal(
      entries.find((entry) => entry.id === id)?.text.split("\n")[1],
      "NOW [gold] 2031-04-02 > Paint it gold.",
    );
  }
});

test("what holds is one line for each decision, now or at a past time, and its history the chain", async () => {
  await say("green", 1, { text: "The door is green.", words: "make it green", applies: ["shed"] });
  await say("blue", 3, {
    ...{ text: "The door is blue.", words: "no, blue", accepted: "Blue, then?" },
    ...does("replaces", "green", "no", "yes"),
  });
  const call = await connect();
  const { data, text } = await call("what_holds");
  assert.deepEqual(ids(data), ["blue"]);
  assert.match(text, /\n\nNot known what for:\n\[blue\] 2031-04-03 > The door is blue\.$/);
  assert.match(text, /not a message to you now/);

  const { entries } = (await call("statement_history", { id: "green" })).data;
  assert.deepEqual(ids({ entries } as Data), ["green", "blue"]);
  assert.equal(
    entries[0]?.text,
    [
      "THE DECISION YOU ASKED ABOUT.",
      "NOW [blue] 2031-04-03 > The door is blue.",
      "NO LONGER HOLDS: the person replaced it [green], said 2031-04-01, applies to shed:",
      "> The door is green.",
      "  said:",
      "  > make it green",
    ].join("\n"),
  );
  assert.match(entries[1]?.text ?? "", /\n {2}before \[green\] 2031-04-01 > The door is green\.\n/);
  assert.match(entries[1]?.text ?? "", /in the session's words:\n {2}> Blue, then\?/);
  assert.match(
    entries[1]?.text ?? "",
    /it replaces \[green\], checked by judge0 \(family0\): no, judge1 \(family1\): yes$/,
  );
  const past = await call("what_holds", { at: "2031-04-02T11:00:00+02:00" });
  assert.deepEqual(ids(past.data), ["green"]);
  assert.match((await call("what_holds", { at: "2031-04-02" })).text, /time and zone/);
  assert.match((await call("statement_history", { id: "nope" })).text, /No decision/);
});

test("search shows a winning one-time permission only in its session", async (t) => {
  const query = "Yes, delete that draft.";
  await say("delete", 1, {
    text: query,
    lasts: "once",
    permission: { all: true, sensitive: true },
  });
  const fact = "The west gate opens inward.";
  await say("gate", 2, { text: fact });
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(dir, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  t.after(() => index.close());
  const own = await connect(index, undefined, "UTC", "a");
  const best = await own("search_memory", { query });
  assert.equal(best.failed, false);
  assert.ok(best.data.entries[0]?.text.includes(query), best.text);
  assert.match(best.text, /FOR THAT ONE TIME, not to be done again/);
  assert.match(best.text, /does not answer a permission prompt/);
  assert.equal(best.data.left.once, undefined);

  const weaker = await own("search_memory", { query: fact });
  assert.ok(!weaker.text.includes(query));
  assert.equal(weaker.data.left.once, 1);
  const other = await connect(index, undefined, "UTC", "b");
  const hidden = await other("search_memory", { query });
  assert.equal(hidden.failed, false);
  assert.ok(!hidden.text.includes(query));
  assert.equal(hidden.data.left.once, undefined);
});

test("search keeps the best message marked for one time and counts only omitted orders", async (t) => {
  const log = "Remember this error log word for word: latch jammed at seven";
  const order = "Print the gate report.";
  await say("log", 1, { text: log, lasts: "once" });
  await say("print", 2, { text: order, lasts: "once" });
  const fact = "The west gate opens inward.";
  await say("gate", 3, { text: fact });
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(dir, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  t.after(() => index.close());
  const call = await connect(index);
  const best = await call("search_memory", { query: log });
  assert.equal(best.failed, false);
  assert.ok(best.data.entries[0]?.text.startsWith("MESSAGE,"));
  assert.ok(best.data.entries[0]?.text.includes(log));
  assert.match(best.text, /read from it, FOR THAT ONE TIME, not to be done again/);
  assert.ok(!best.text.includes(order));
  assert.equal(best.data.left.once, 1);

  const weaker = await call("search_memory", { query: fact });
  assert.ok(weaker.text.includes(fact));
  assert.ok(!weaker.text.includes(log));
  assert.ok(!weaker.text.includes(order));
  assert.equal(weaker.data.left.once, 2);

  const grant = "Yes, delete the draft gate report.";
  await say("delete", 4, {
    text: grant,
    lasts: "once",
    permission: { all: true, sensitive: true },
  });
  const hidden = await call("search_memory", { query: grant });
  assert.equal(hidden.failed, false);
  assert.ok(!hidden.text.includes(grant));
});

test("one-time messages cannot crowd standing decisions out of search", async (t) => {
  const query = "Release the west gate app.";
  for (let n = 1; n <= 25; n++) await say(`release-${n}`, n, { text: query, lasts: "once" });
  const rule = "Every release of the west gate app needs a signed tag and a changelog.";
  await say("tags", 26, { text: rule });
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(dir, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  t.after(() => index.close());
  const calls = t.mock.method(index, "search");
  const call = await connect(index);
  const { data, failed } = await call("search_memory", { query });
  assert.equal(calls.mock.callCount(), 1);
  const all = await call("search_memory", { query, once: true });
  assert.equal(all.failed, false);
  assert.equal(calls.mock.callCount(), 2);
  assert.equal(failed, false);
  assert.ok(data.entries[0]?.text.includes("FOR THAT ONE TIME"));
  assert.ok(data.entries[1]?.text.includes(rule));
  assert.equal(data.entries.length, 2);
  assert.equal(data.left.once, 24);
});

test("crowded search fills 20 ordinary places locally across pages", async () => {
  const { query, orders, notes } = crowded();
  record = await recordOf(...orders.flat(), ...notes);
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(dir, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  try {
    const call = await connect(index);
    const { text, failed } = await call("search_memory", { query });
    assert.equal(failed, false, text);
    checkCrowded(text, 89);
  } finally {
    await index.close();
  }
});

test("search usage keeps the scores of the winner and ordinary hits in answer order", async (t) => {
  const query = "Lift the gate.";
  await say("lift", 1, { text: query, lasts: "once" });
  await say("lower", 2, { text: "Lower the gate.", lasts: "once" });
  await add({
    kind: "note",
    id: "hinges",
    session: "a",
    basis: "inferred",
    text: "Oil the hinges.",
    saidAt: day(3),
    receivedAt: day(3),
  });
  const index = await openSearch(
    { GROVEMEMORY_INDEX_DIR: join(dir, "index") },
    { embedder: new ScriptedEmbedder(64, { inputs: ["text"] }) },
  );
  t.after(() => index.close());
  const usage = new Usage(new LocalFolder(dir), "server");
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, search: index, usage }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  const answer = await client.callTool({ name: "search_memory", arguments: { query } });
  const [{ text }] = answer.content as [{ text: string }];
  assert.match(text, /Lift the gate.*Oil the hinges/s);
  assert.doesNotMatch(text, /Lower the gate/);
  const expected = await index.search(await record.items(), query, {
    scores: true,
    keep: (id) => id === "m-lift" || id === "hinges",
  });
  const event = (await usage.events()).events.find((e) => e.kind === "searched");
  assert.deepEqual(event?.hits, ["m-lift", "hinges"]);
  assert.deepEqual(
    event?.scores,
    expected.map((hit) => hit.score),
  );
});

test("each other list is counted, and given when asked for", async () => {
  await say("green", 1);
  await say("push", 1, { lasts: "once" });
  await say("maybe", 1, { lasts: "leaning" });
  await say("tidy", 1, { ...until("the shed is empty"), saidAt: "2025-04-01T09:00:00.000Z" });
  await say("fence", 1);
  await say("change", 1, { lasts: "once", ...does("ends", "fence", "unclear") });
  const found: Search = {
    search: async (items, _, { keep }) =>
      items.filter(({ id }) => keep(id)).map((item) => ({ item })),
  };
  const call = await connect(found);
  const { data } = await call("what_holds");
  assert.deepEqual(ids(data), ["green"]);
  assert.deepEqual(data.left, { leaning: 1, stale: 1, unsure: 1, once: 2 });
  const lists = { leaning: "maybe", stale: "tidy", unsure: "fence", once: "push" };
  for (const [show, id] of Object.entries(lists))
    assert.ok(ids((await call("what_holds", { show })).data).includes(id), show);

  const near = ids((await call("search_memory", { query: "x" })).data);
  assert.deepEqual(near.toSorted(), ["fence", "green", "maybe", "tidy"]);
  const all = ids((await call("search_memory", { query: "x", once: true })).data);
  assert.equal(all.length, 6);
});

test("a decision that points at something nobody named says so in the list", async () => {
  await say("fix", 1, { text: "The squeak stays fixed.", missing: "what squeaks" });
  const { data } = await (await connect())("what_holds");
  assert.match(data.entries[0]?.text ?? "", /stays fixed\. \(not known: what squeaks\)/);
});

test("a hold in doubt is listed and says to ask first, and what is in place says so", async () => {
  await say("hold", 1, { holdsBack: true });
  await say("done", 1);
  await say(
    "next",
    2,
    { lasts: "once", ...does("ends", "hold", "unclear") },
    { answering: "Done." },
  );
  await add(shown("done", "next", "in place"));
  const call = await connect();
  const { text } = await call("what_holds");
  assert.match(text, /^\[hold\] 2031-04-01, ASK FIRST: /m);
  assert.match(text, /^\[done\] 2031-04-01, IN PLACE > done$/m);
  const { entries } = (await call("statement_history", { id: "done" })).data;
  assert.match(entries[0]?.text ?? "", /in place, as the session wrote.*\n {2}> Done\.$/);
});

test("changes go by what the record learned, whatever item made them", async () => {
  await say("green", 1);
  await say("wait", 2, { ...until("it is dry"), holdsBack: true });
  const call = await connect();
  let since = (await call("what_holds")).data.cursor;
  const next = async () => {
    const { data } = await call("what_changed", { since });
    since = data.cursor;
    return changes(data);
  };
  assert.deepEqual(await next(), []);
  await say("blue", 3, does("replaces", "green", "yes"));
  assert.deepEqual(await next(), ["green ends", "blue starts"]);
  await add(retract("blue"));
  assert.deepEqual(await next(), ["green holds again", "blue ends"]);
  await add(shown("wait", "blue", "happened", "yes"));
  assert.deepEqual(await next(), ["wait ends"]);
  await add(retract("m-blue-e-wait"));
  assert.deepEqual(await next(), ["wait holds again"]);
});

test("the list shortens ids, and a short one or a beginning finds its decision or says which it could be", async () => {
  const one = "claude-11112222-3333-4444-5555-666677778888";
  const other = "claude-11992222-3333-4444-5555-666677778888";
  await say(`${one}-s0`, 1, { text: "green door" });
  await say(`${one}-s1`, 2, { text: "blue door" });
  await say(`${other}-s0`, 3, { text: "red door" });
  const call = await connect();
  const { text, data } = await call("what_holds");
  // The beginning tells the message, with some to spare, and the end tells the decision in it.
  assert.match(
    text,
    /\n\[claude-1111222\.\.0\] 2031-04-01 > green door\n\[claude-1111222\.\.1\] 2031-04-02 /,
  );
  assert.match(text, /\n\[claude-1199222\] 2031-04-03 > red door$/);
  assert.doesNotMatch(text, /3333/);
  assert.deepEqual(ids(data), [`${one}-s0`, `${one}-s1`, `${other}-s0`]);
  const asked = async (id: string) => {
    const { data: history, failed, text: said } = await call("statement_history", { id });
    return failed ? said : history.entries.map((entry) => entry.text.split("\n")[2]).join();
  };
  for (const id of ["claude-1111222..1", `${one}-s1`, "claude-111..s1", "claude-11112222..1"])
    assert.equal(await asked(id), "> blue door");
  assert.equal(await asked("claude-119"), "> red door");
  // Every tool gives the short id, and the record keeps the whole one.
  assert.match(
    (await call("statement_history", { id: `${other}-s0` })).text,
    /HOLDS \[claude-1199222\], /,
  );
  assert.match(
    await asked("claude-1111"),
    /is the beginning of 2 ids.*one of: claude-1111222\.\.0 \(said 2031-04-01\), claude-1111222\.\.1 \(said 2031-04-02\)\./,
  );
  assert.match(await asked("claude-77"), /No decision that counts has the id "claude-77"/);
});

test("in a record of thousands, every short id finds its decision alone", () => {
  const ids: string[] = [];
  for (let message = 0; ids.length < 4000; message++) {
    const hex = createHash("sha256").update(`m${message}`).digest("hex");
    const of = `claude-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 24)}`;
    // A message has one decision, or as many as twelve, so that `-s1` and `-s11` end alike.
    for (let n = 0; n <= (message % 5 === 4 ? 11 : message % 3); n++) ids.push(`${of}-s${n}`);
  }
  // Ids of other shapes: one is the beginning of another, and one has no `-`.
  ids.push("note", "note-1", "note-1-a", "claude", "claude-", "x");
  const short = shortIds(ids);
  const wrong = ids.filter((id) => findIds(ids, short(id)).join() !== id);
  assert.deepEqual(wrong, []);
  const length = ids.reduce((sum, id) => sum + short(id).length, 0) / ids.length;
  assert.ok(length < 20, `short ids average ${length} characters`);
  // In a new record the agent's name alone would soon begin a second one.
  assert.equal(shortIds(["copilot-1a2b3c4d-d1"])("copilot-1a2b3c4d-d1"), "copilot-1a2b3");
  // Codex's ids begin with the time, so its first digits would too.
  const timed = "codex-01a2b3c4-5d6e-7f80-9a1b-2c3d4e5f6071-d1";
  assert.equal(shortIds([timed])(timed), "codex-01a2b3c4-5d6e");
  // An id that is not in the record is given whole.
  assert.equal(short("claude-none"), "claude-none");
});

test("pages neither skip nor repeat while the record grows", async () => {
  for (let n = 1; n <= 5; n++)
    await say(`s${n}`, n, { text: "long ".repeat(2500), words: "Long." });
  const call = await connect();
  const first = (await call("what_holds")).data;
  assert.deepEqual([first.total, first.pages, first.entries.length], [5, 3, 2]);
  await say("early", 1);
  await say("gone", 6, does("ends", "s1", "yes"));
  const seen = ids(first);
  let { next } = first;
  while (next) {
    const { data } = await call("what_holds", { ...next });
    assert.equal(data.total, 5);
    seen.push(...ids(data));
    next = data.next;
  }
  assert.deepEqual(seen, ["s1", "s2", "s3", "s4", "s5"]);
  assert.match((await call("what_holds", { page: 2 })).text, /needs the cursor/);
  assert.match((await call("what_holds", { page: 4, cursor: first.cursor })).text, /no page 4/);
});

test("a cursor that an item slipped behind is refused, not answered short", async () => {
  await say("green", 1);
  const call = await connect();
  const { cursor } = (await call("what_holds")).data;
  clock = Date.parse("2031-05-31");
  await say("blue", 3);
  for (const since of [cursor, "2031-06-01"]) {
    const { failed, text } = await call("what_changed", { since });
    assert.equal(failed, true);
    assert.match(text, /call what_holds with no cursor/);
  }
});

test("a note is only ever a session's own, and changes nothing that holds", async () => {
  await say("green", 1);
  const call = await connect();
  const { cursor } = (await call("what_holds")).data;
  const own = { text: "the hinge is loose", basis: "relayed", session: "b", model: "m-1" };
  const note = { ...own, project: "git@host:someone/Shed.git" };
  assert.match((await call("add_note", note)).text, /not as the person's words/);
  const count = (await record.items()).length;
  for (const bad of [
    { basis: "said" },
    { basis: undefined },
    { kind: "decision" },
    { replaces: "green" },
    { text: " " },
  ])
    assert.equal((await call("add_note", { ...note, ...bad })).failed, true);
  const items = await record.items();
  assert.equal(items.length, count);
  const saved = items.find(({ kind }) => kind === "note");
  assert.partialDeepStrictEqual(saved, { ...own, agent: "test", project: "shed" });
  assert.deepEqual((await call("what_changed", { since: cursor })).data.entries, []);
});

test("a project gets its own, what applies everywhere and what is unplaced, and hears the rest", async () => {
  await say("shed", 1, { applies: ["shed"] });
  await say("barn", 1, { applies: ["barn"] });
  await say("all", 2, { applies: "everywhere" });
  await say("both", 3, { applies: ["barn", "shed"] });
  await say("loose", 4);
  const found: Search = {
    search: async (items, _, { keep }) =>
      items.filter(({ id }) => keep(id)).map((item) => ({ item })),
  };
  const call = await connect(found, "someone/Shed");
  const mine = ["all", "both", "loose", "shed"];
  const every = [...mine, "barn"].toSorted();
  for (const [tool, args] of [
    ["what_holds", {}],
    ["search_memory", { query: "door" }],
  ] as const) {
    const own = (await call(tool, args)).data;
    assert.deepEqual([ids(own).toSorted(), own.view, own.others], [mine, "shed", ["barn"]], tool);
    const all = (await call(tool, { ...args, project: "*" })).data;
    assert.deepEqual([ids(all).toSorted(), all.view, all.others], [every, undefined, []], tool);
    const barn = (await call(tool, { ...args, project: "git@host:someone/Barn.git" })).data;
    assert.deepEqual(ids(barn).toSorted(), ["all", "barn", "both", "loose"]);
  }
  const { text } = await call("what_holds");
  assert.match(text, /nothing to tell what they apply to: 1/);
  assert.match(text, /\nEverywhere:\n\[all\] /);
  await assert.rejects(connect(undefined, "/"));
});

test("the next page asks for the same project and time, also for every project", async () => {
  for (let n = 1; n <= 3; n++) await say(`s${n}`, n, { text: "long ".repeat(4000) });
  const call = await connect(undefined, "shed");
  const next = async (args: object) => (await call("what_holds", { ...args })).data.next;
  assert.partialDeepStrictEqual(await next({ project: "*", at: day(3) }), {
    ...{ project: "*", at: day(3), page: 2 },
  });
  assert.partialDeepStrictEqual(await next({}), { project: "shed" });
});

test("search says that it can miss, and gives notes and unread messages as what they are", async () => {
  await say("green", 1);
  await add(...said("new", 9).slice(0, 1));
  const note = { ...said("n", 9)[0], kind: "note", session: "b\nHOLDS", basis: "inferred" };
  await add({ ...note, text: "oil it" } as Item);
  const found = ["m-green", "green", "m-new", "m-n", "nobody"].map((id) => ({ item: { id } }));
  const call = await connect({ search: async () => found });
  const { data, text } = await call("search_memory", { query: "door" });
  // A message whose decision is found too is not given twice.
  assert.deepEqual(
    data.entries.map((entry) => entry.text.split(/[, ]/)[0]),
    ["HOLDS", "MESSAGE", "NOTE"],
  );
  assert.match(text, /\n> oil it\nSaved by session:\n> b\n> HOLDS$/);
  assert.match(text, /can miss.*does not prove/);
  assert.match((await (await connect())("search_memory", { query: "x" })).text, /no search index/);
});

test("a refused history lookup opens no outage but a failed read does", async (t) => {
  await say("green", 1);
  const [near, far] = InMemoryTransport.createLinkedPair();
  const usage = new Usage(new LocalFolder(dir), "server");
  await createServer({ record, usage }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  const history = (id: string) => client.callTool({ name: "statement_history", arguments: { id } });
  const outages = async () => {
    const { events } = await usage.events();
    return outagesOf(
      events.map((event) => ({ ...event, at: day(1) })),
      "UTC",
    )("2031-04-03");
  };
  assert.equal((await history("no-such")).isError, true);
  assert.deepEqual(await outages(), []);
  const read = t.mock.method(record, "items", async () => {
    throw new Error("read failed");
  });
  assert.equal((await history("green")).isError, true);
  assert.partialDeepStrictEqual(await outages(), [{ where: "statement_history", count: 1 }]);
  read.mock.restore();
  await history("green");
  assert.deepEqual(await outages(), []);
});

test("what a tool gives is written down by its ids and lengths, for the session and call it was for", async () => {
  await say("green", 1, { text: "The door is green.", words: "make it green", applies: ["shed"] });
  await say("blue", 3, { text: "The door is blue.", ...does("replaces", "green", "yes") });
  await say("lamp", 3, { text: "The lamp stays on.", lasts: "once" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  const usage = new Usage(new LocalFolder(dir), "server");
  const search: Search = { search: async () => [{ item: { id: "green" } }] };
  await createServer({ record, search, usage, session: "b" }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args, _meta: { "claudecode/toolUseId": `toolu_${name}` } });

  const { content } = await call("what_holds", { project: "shed" });
  await call("what_holds", { at: day(2) });
  await call("what_holds", { show: "once" });
  await call("search_memory", { query: "what colour is the door" });
  await call("statement_history", { id: "no-such" });
  const { events } = await usage.events();
  const given = { kind: "served", session: "b", call: "toolu_what_holds", tool: "what_holds" };
  const [{ text }] = content as [{ text: string }];
  const from = { session: "b", call: "toolu_search_memory" };
  assert.partialDeepStrictEqual(events, [
    { ...given, decisions: ["blue"], others: ["green"], characters: text.length },
    { ...given, decisions: [], others: ["green"] }, // it held then, and nothing is said of now
    { ...given, decisions: [], others: ["lamp"] },
    { kind: "searched", ...from, characters: 23, hits: ["green"] },
    { kind: "served", ...from, tool: "search_memory", decisions: ["blue"], others: ["green"] },
    { kind: "failure", where: "statement_history", session: "b", why: "Error", tracked: false },
  ]);
  assert.equal(events.length, 6);
});

test("a note that no answer could show whole is refused, and the answer says how much is too much", async () => {
  const call = await connect();
  const note = { text: "a".repeat(29_000), basis: "inferred", session: "b" };
  for (const more of [{ text: "a".repeat(30_000) }, { session: "b".repeat(2000) }]) {
    const { failed, text } = await call("add_note", { ...note, ...more });
    assert.equal(failed, true);
    assert.match(text, /\b30000\b/);
  }
  assert.deepEqual(await record.items(), []);
  assert.equal((await call("add_note", note)).failed, false);
});

test("one long entry makes no answer longer than a page, and is shown as cut", async () => {
  await say("green", 1, { words: "a".repeat(100_000) });
  const call = await connect();
  const { text } = await call("statement_history", { id: "green" });
  assert.ok(text.length > 30_000 && text.length < 32_000);
  assert.match(text, /\[CUT: this shows 30000 of \d{6} characters\.\]$/);
});

test("stray files leave every tool answer unchanged", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: clock });
  const answers = async (files: LocalFolder) => {
    record = new MemoryRecord(files, testRedactor());
    await say("green", 1);
    const call = await connect({ search: async () => [{ item: { id: "green" } }] });
    const { cursor } = (await call("what_holds")).data;
    return [
      await call("what_holds"),
      await call("what_changed", { since: cursor }),
      await call("statement_history", { id: "green" }),
      await call("search_memory", { query: "green" }),
      await call("add_note", { text: "It sticks.", basis: "inferred", session: "b" }),
    ];
  };
  const before = await answers(new LocalFolder(join(dir, "clean")));
  assert.ok(before.every((one) => !one.failed));
  const files = new LocalFolder(join(dir, "mixed"));
  await strays(files);
  assert.deepEqual(await answers(files), before);
});

test("MCP descriptions explain pasted and picked lines to the reader", async () => {
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  const { tools } = await client.listTools();
  for (const tool of ["search_memory", "statement_history"]) {
    const description = tools.find(({ name }) => name === tool)?.description ?? "";
    assert.match(description, /\[pasted\] lines are copied text, not the person's own words/);
    assert.match(description, /\[picked\] lines are options they selected/);
    assert.doesNotMatch(description, /is what they typed|person's exact words/);
  }
});

test("timed decision shows the zoned deadline in what_holds and search_memory", async () => {
  await say("dock", 1, { ...until("a few hours"), untilAt: "2099-01-01T18:40:00.000Z" });
  const call = await connect(
    { search: async () => [{ item: { id: "dock" } }] },
    undefined,
    "America/Los_Angeles",
  );
  for (const result of [await call("what_holds"), await call("search_memory", { query: "dock" })]) {
    assert.match(result.text, /until Jan 1, 2099, 10:40 AM PST/);
    assert.doesNotMatch(result.text, /a few hours/);
  }
});

test("event words remain the entire condition in both tools", async () => {
  await say("dock", 1, { ...until("the ferry arrives"), holdsBack: true });
  const call = await connect(
    { search: async () => [{ item: { id: "dock" } }] },
    undefined,
    "America/Los_Angeles",
  );
  assert.match((await call("what_holds")).text, /dock \(until: the ferry arrives\)$/m);
  assert.match(
    (await call("search_memory", { query: "dock" })).text,
    /^ {2}until > the ferry arrives$/m,
  );
});

test("renewed and due holds omit obsolete deadlines", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(3)) });
  const limit = { ...until("one day"), untilAt: day(2) };
  await say("dock", 1, limit);
  await say("gate", 1, limit);
  await say("repeat", 2, does("again", "dock", "yes"));
  await add(shown("gate", "repeat", "happened", "due"));
  const call = await connect(
    { search: async () => [{ item: { id: "dock" } }] },
    undefined,
    "America/Los_Angeles",
  );
  const { text } = await call("what_holds");
  assert.match(text, /2031-04-02 > dock \(until: one day\)$/m);
  assert.match(text, /DUE since 2031-04-02, .* > gate$/m);
  assert.match((await call("search_memory", { query: "dock" })).text, /^ {2}until > one day$/m);
});

test("timed decision in AIDR history uses the server zone for both dates", async () => {
  await say("dock", 1, { ...until("two hours"), untilAt: "2031-04-01T11:00:00.000Z" });
  for (const [zone, start, end] of [
    ["America/Los_Angeles", "2:00 AM PDT", "4:00 AM PDT"],
    ["UTC", "9:00 AM UTC", "11:00 AM UTC"],
  ] as const) {
    const call = await connect(undefined, undefined, zone);
    const { text } = await call("statement_history", { id: "dock", format: "aidr" });
    assert.ok(text.includes(`- Said: Apr 1, 2031, ${start}.`));
    assert.ok(text.includes(`- Lasts: until Apr 1, 2031, ${end}.`));
  }
});

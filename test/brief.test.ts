import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { BriefEntry } from "../src/answers.ts";
import { createBriefs, keptBriefs } from "../src/brief.ts";
import { holding } from "../src/holding.ts";
import type { Decision, Item } from "../src/items.ts";
import { createServer } from "../src/mcp.ts";
import type { Models } from "../src/models.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, does, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

type Row = { n: number; words: string };
type Lines = { decisions: number[]; text: string }[];
let folder: string;
let sent: string[][];
let write: (rows: Row[]) => Lines;
let verdict: (line: string) => string;

/** One short line for all the decisions, that passes. */
const joined = (rows: Row[]): Lines => [{ decisions: rows.map(({ n }) => n), text: "all" }];
const each = (rows: Row[]): Lines =>
  rows.map(({ n, words }) => ({ decisions: [n], text: words.slice(0, 5) }));

beforeEach(async (t) => {
  folder = await mkdtemp(join(tmpdir(), "brief-"));
  (t as TestContext).after(() => rm(folder, { recursive: true }));
  sent = [];
  write = joined;
  verdict = () => "same";
});
const models = {
  answer: async (_: string, { prompt }: { prompt: string }) => {
    const rows = JSON.parse(prompt) as Row[];
    sent.push(rows.map(({ words }) => words));
    return { lines: write(rows) };
  },
  choose: async (_: string, { text }: { text: string }) => ({
    choice: verdict(JSON.parse(text).line),
    confidence: 1,
  }),
} as unknown as Models;
const open = (writer = "w") =>
  createBriefs({ models: async () => models, folder, writer, checker: "c" });

/** A decision about the project `shed`, unless another place is given. */
const say = (id: string, n: number, more: Partial<Decision> & { message?: never } = {}) =>
  said(id, n, { text: `${id} it is, please and thank you`, applies: ["shed"], ...more });
const show = (entries: BriefEntry[]) =>
  entries.map((e) =>
    e.type === "decision"
      ? `${e.id} whole`
      : `${e.decisions.join("+")} ${e.wordsOf === "a brief" ? e.text : "as it is"}`,
  );
const brief = async (items: Item[], project = "shed", briefs = open()) =>
  show((await briefs.of(items, project)).entries);
const three = [...say("green", 1), ...say("blue", 2), ...say("red", 3)];

test("a line that is wrong, and a decision that no line covers, give way to the decision itself", async () => {
  write = (rows) => each(rows).slice(0, 2);
  verdict = (line) => (line === "blue" ? "more" : "same");
  assert.deepEqual(await brief(three), ["red as it is", "blue as it is", "green green"]);
  sent = [];
  assert.equal((await brief(three)).length, 3);
  assert.deepEqual(sent, []);
});

test("a line that cites what it was not given, or what another line has, is not used", async () => {
  write = () => [
    { decisions: [1, 9], text: "a" },
    { decisions: [2], text: "b" },
    { decisions: [2, 3], text: "c" },
    { decisions: [], text: "d" },
  ];
  assert.deepEqual(await brief(three), ["red as it is", "blue b", "green as it is"]);
});

test("a line goes when a decision it cites stops holding, and only the rest is paid for", async () => {
  assert.deepEqual(await brief(three), ["green+blue+red all"]);
  const later = [...three, ...say("plum", 4, does("replaces", "green", "yes"))];
  write = each;
  assert.deepEqual(await brief(later), ["plum plum", "red red i", "blue blue"]);
  sent = [];
  const next = [...later, ...say("grey", 5)];
  assert.equal((await brief(next)).length, 4);
  assert.deepEqual(sent, [["grey it is, please and thank you"]]);
});

test("what waits for an event or has to be asked about is given whole, and never sent", async () => {
  const until = { lasts: "until", until: "the paint is dry" } as const;
  const items = [
    ...three,
    ...say("wait", 4, until),
    ...say("hold", 5, { holdsBack: true }),
    ...say("push", 6, { lasts: "once", ...does("ends", "hold", "unclear") }),
  ];
  const { entries } = await open().of(items, "shed", day(6));
  assert.deepEqual(show(entries), ["hold whole", "wait whole", "green+blue+red all"]);
  assert.equal(sent.flat().length, 3);
});

test("a project pays for its own decisions, and once for what applies everywhere", async () => {
  const items = [
    ...say("green", 1),
    ...say("blue", 2, { applies: ["barn"] }),
    ...say("red", 3, { applies: "everywhere" }),
  ];
  assert.deepEqual(await brief(items), ["red all", "green all"]);
  assert.equal(sent.length, 2);
  sent = [];
  assert.deepEqual(await brief(items, "barn"), ["red all", "blue all"]);
  assert.deepEqual(sent, [["blue it is, please and thank you"]]);
});

test("a kept file that is broken, deleted or by another model is made again", async () => {
  await brief(three);
  const [file = ""] = await readdir(folder);
  await writeFile(join(folder, file), "{");
  await brief(three);
  await rm(join(folder, file));
  await brief(three);
  await brief(three, "shed", open("w2"));
  assert.equal(sent.length, 4);
});

test("when no model answers, the decisions are given and a later call tries again", async () => {
  verdict = () => {
    throw new Error("busy");
  };
  const { entries, failed } = await open().of(three, "shed");
  assert.deepEqual([show(entries).length, failed], [3, "busy"]);
  verdict = () => "same";
  assert.deepEqual(await brief(three), ["green+blue+red all"]);
});

test("what_holds gives a brief of one project, and its pages are of one brief", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "brief-"));
  t.after(() => rm(dir, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(dir), testRedactor(), () => new Date(0));
  const long = (id: string, n: number) => say(id, n, { text: `${id} ${"long ".repeat(4000)}` });
  for (const { receivedAt: _, ...item } of [...long("green", 1), ...long("blue", 2)] as Item[])
    await record.add(item);
  write = () => [];
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, briefs: open() }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  const ask = async (args: object) => {
    const result = await client.callTool({ name: "what_holds", arguments: { ...args } });
    const [{ text }] = result.content as [{ text: string }];
    const next = /^NOT COMPLETE\. Next page: call again with (.*)$/m.exec(text)?.[1];
    // The lines of this page: the decisions each stands for.
    const lines = [...text.matchAll(/^((?:\[\S+\] )+)\d{4}-\d\d-\d\d.*? > /gm)];
    return {
      failed: result.isError === true,
      lines: lines.map(([, ids = ""]) => ids.trim()),
      next: next ? JSON.parse(next) : {},
    };
  };
  const first = await ask({ show: "brief", project: "git@host:someone/Shed.git" });
  assert.deepEqual(first.lines, ["[blue]"]);
  // Another session's brief now has one line for both.
  await rm(folder, { recursive: true });
  write = joined;
  await open().of(await record.items(), "shed");
  const second = await ask(first.next);
  assert.deepEqual(second.lines, ["[green]"]);
  for (const bad of [{}, { project: "shed", at: "2031-04-02T00:00:00Z" }])
    assert.equal((await ask({ show: "brief", ...bad })).failed, true);
});

test("without models the kept lines are given, and none is written or lost", async () => {
  const items = [...say("green", 1), ...say("blue", 2)];
  await brief(items);
  const env = { GROVEMEMORY_BRIEF_DIR: folder, GROVEMEMORY_BRIEF_CHECKER: "c" };
  const kept = (writer: string) =>
    brief(
      [...items, ...say("red", 3)],
      "shed",
      keptBriefs({ ...env, GROVEMEMORY_BRIEF_WRITER: writer }),
    );
  assert.deepEqual(await kept("w"), ["red as it is", "green+blue all"]);
  assert.deepEqual(await kept("another"), ["red as it is", "blue as it is", "green as it is"]);
  assert.deepEqual(await kept("w"), ["red as it is", "green+blue all"]);
});

test("overlapping project briefs that fit need no recall", async () => {
  const projects = ["shed", "fence"];
  const items = [
    ...say("both", 1, { applies: projects }),
    ...say("hinges", 2),
    ...say("posts", 3, { applies: ["fence"] }),
  ];
  const record = new MemoryRecord(new LocalFolder(join(folder, "record")), testRedactor());
  for (const { receivedAt: _, ...item } of items) await record.add(item);
  const ready = new Ready(folder);
  await ready.make(record);
  for (const project of projects) await brief(await record.items(), project);
  const kept = createBriefs({ folder, writer: "w", checker: "c" });
  const list = await holding(ready, kept).list(projects, 4000);
  assert.deepEqual(list.decisions.sort(), ["both", "hinges", "posts"]);
  assert.equal(list.recall, undefined);
  assert.doesNotMatch(list.text, /more hold/);
  assert.equal(list.text.match(/> all/g)?.length, 2);
});

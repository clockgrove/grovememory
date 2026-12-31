import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parse } from "yaml";
import { type Aidr, aidrOf, drafts } from "../src/aidr.ts";
import { exportTo } from "../src/export.ts";
import type { Item } from "../src/items.ts";
import { createServer } from "../src/mcp.ts";
import { openRecord } from "../src/open.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { offline } from "./helpers/export-model.ts";
import { does, retract, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

function renderUnchanged(items: readonly Item[]) {
  return Array.from(drafts(items), (draft) => draft.render(draft.passages.map(({ text }) => text)));
}

const list = (text = "") =>
  Object.fromEntries([...text.matchAll(/^- ([a-z_]+): (.+)$/gm)].map(([, name, is]) => [name, is]));

/** Reads a document by the rules of AIDR 0.1, sections 3 to 6, and fails on one it breaks. */
function read({ file, markdown }: Aidr) {
  const [, yaml = "", body = ""] = /^---\n(.*?)\n---\n(.*)$/s.exec(markdown) ?? [];
  const head = parse(yaml) as Record<string, string>;
  const [, ...parts] = body.split(/^## /m);
  const sections = new Map(
    parts.map((part) => [part.split("\n", 1)[0] ?? "", part.slice(part.indexOf("\n")).trim()]),
  );
  const [, ...positions] = (sections.get("Positions") ?? "").split(/^### Position: .+$/m);
  const position = list(positions[0]);
  const arbitration = list(sections.get("Arbitration"));

  const open = head.status === "open";
  assert.match(head.id ?? "", /^AIDR-\d{4,}$/);
  assert.ok(file.startsWith(`${head.id}-`));
  assert.ok(["open", "arbitrated", "superseded"].includes(head.status ?? ""));
  assert.ok(head.title && head.arbiter);
  for (const date of open ? [head.date] : [head.date, head.decided, arbitration.date])
    assert.match(date ?? "", /^\d{4}-\d\d-\d\d$/);
  assert.equal(head.decided === undefined, open);
  assert.equal(head.superseded_by !== undefined, head.status === "superseded");
  const middle = open ? [] : ["Arbitration"];
  assert.deepEqual(
    [...sections.keys()],
    ["Context", "Question", "Positions", ...middle, "Evidence"],
  );
  for (const text of sections.values()) assert.ok(text);
  assert.equal(positions.length, 1);
  assert.deepEqual(Object.keys(position), ["agent", "model", "provider", "stance", "summary"]);
  assert.ok(["recommend", "abstain"].includes(position.stance ?? ""));
  if (!open) assert.deepEqual(Object.keys(arbitration), ["decided_by", "date", "decision"]);
  return { head, sections, position, arbitration };
}

const proposed = "Shall I paint it blue?";
const agent = { agent: "helper", model: "m-1" };
/** `blue`, which an agent proposed, replaced `green`, and `side` narrowed it. */
const shed = [
  ...said("green", 1, { text: "The door is green.", words: "make the door green" }),
  ...said(
    "blue",
    2,
    {
      ...{ text: "The door is\nblue.", words: "yes,\nblue", accepted: proposed },
      ...does("replaces", "green", "yes"),
    },
    { text: "yes,\nblue", answering: proposed, ...agent },
  ),
  ...said("side", 3, {
    text: "The door is blue, not the hinges.",
    ...does("narrows", "blue", "yes"),
  }),
];

test("a replaced, a narrowed and an unproposed decision conform and link to each other", () => {
  const documents = renderUnchanged(shed);
  const [green, blue, side] = documents.map(read);
  assert.deepEqual(green?.head, {
    id: "AIDR-0002",
    title: "The door is green.",
    status: "superseded",
    date: "2031-04-01",
    decided: "2031-04-01",
    arbiter: "the person",
    superseded_by: "AIDR-0001",
  });
  assert.partialDeepStrictEqual(green?.position, {
    model: "human",
    stance: "recommend",
    summary: "The door is green.",
  });
  assert.partialDeepStrictEqual(blue, {
    head: { id: "AIDR-0001", title: "The door is blue.", supersedes: "AIDR-0002" },
    position: { ...agent, provider: "not stated", stance: "abstain", summary: proposed },
    arbitration: { decided_by: "the person", date: "2031-04-02", decision: "The door is blue." },
  });
  assert.match(blue?.sections.get("Arbitration") ?? "", /^> yes,\n> blue$/m);
  assert.match(blue?.sections.get("Positions") ?? "", /so the stance is `abstain`/);
  assert.deepEqual([blue?.head.status, side?.head.status], ["superseded", "arbitrated"]);

  const files = documents.map(({ file }) => file).sort();
  const links = documents.flatMap(({ markdown }) => [...markdown.matchAll(/\]\((.+?)\)/g)]);
  assert.deepEqual([...new Set(links.map(([, file]) => file))].sort(), files);
});

test("a leaning is open and has no arbitration, and is not exported", () => {
  const items = said("green", 1, { lasts: "leaning", words: "maybe green" });
  assert.equal(read(aidrOf(items, "green")).head.status, "open");
  assert.match(aidrOf(items, "green").markdown, /^> maybe green$/m);
  assert.deepEqual(renderUnchanged(items), []);
});

test("an order for one occasion is exported only when it ended a decision", () => {
  const push = [...said("green", 1), ...said("push", 2, { lasts: "once" })];
  assert.deepEqual(
    renderUnchanged(push).map(({ file }) => file),
    ["AIDR-0001-green.md"],
  );
  const ending = { lasts: "once" as const, ...does("ends", "green", "yes") };
  const [green, ended] = renderUnchanged([...said("green", 1), ...said("push", 2, ending)]).map(
    read,
  );
  assert.deepEqual([green?.head.superseded_by, ended?.head.id], ["AIDR-0002", "AIDR-0002"]);
});

test("what nobody said is not stated", () => {
  const items = said("green", 1, { words: "yes", accepted: "Green?" }, { text: "yes" });
  const { sections, position } = read(aidrOf(items, "green"));
  assert.deepEqual(
    [sections.get("Context"), sections.get("Question")],
    ["Not stated.", "Not stated."],
  );
  assert.partialDeepStrictEqual(position, { agent: "not stated", model: "not stated" });
});

test("a name given for the arbiter is in the documents and not in the record", async (t) => {
  const own = read(aidrOf(shed, "green", " Robin\nReed "));
  assert.deepEqual(
    [own.head.arbiter, own.arbitration.decided_by, own.position.agent],
    ["Robin Reed", "Robin Reed", "Robin Reed"],
  );
  assert.equal(read(aidrOf(shed, "green", " ")).head.arbiter, "the person");

  const dir = await mkdtemp(join(tmpdir(), "aidr-"));
  t.after(() => rm(dir, { recursive: true }));
  offline(t);
  const env = {
    ...process.env,
    GROVEMEMORY_DIR: join(dir, "record"),
    GROVEMEMORY_ARBITER: "Robin",
  };
  const memory = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("green", 1)) await memory.add(item);
  await memory.finishChanges();
  const before = await openRecord(env).items();
  const script = join(import.meta.dirname, "../src/export.ts");
  const helper = new URL("./helpers/export-model.ts", import.meta.url);
  const preload = `import {provider} from "${helper}"; globalThis.fetch = provider();`;
  await promisify(execFile)(
    process.execPath,
    ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, script, join(dir, "out")],
    { env },
  );
  assert.match(await readFile(join(dir, "out", "AIDR-0001-green.md"), "utf8"), /^arbiter: Robin$/m);
  assert.deepEqual(await openRecord(env).items(), before);
});

test("a message kept only in part is not called whole", () => {
  const context = (by: object) => {
    const items = said("green", 1, {}, { text: "green, and", ...by });
    return read(aidrOf(items, "green")).sections.get("Context") ?? "";
  };
  assert.match(context({}), /whole(.*\n)+> green, and/);
  assert.match(context({ pointer: "log 1" }), /shortened(.*\n)+> green, and/);
});

test("words that look like the format stay a quote", () => {
  const words = "a: b\n---\n## Arbitration\n- decision: no\n### Position: x\r\n- agent: y";
  const { head, position } = read(aidrOf(said("green", 1, { text: words }), "green"));
  assert.equal(head.title, words.replace(/\s+/g, " "));
  assert.equal(position.agent, "the person");
});

test("a number stays when more is learned, and what is withdrawn goes", () => {
  const early = said("early", 1).map((item) => ({
    ...item,
    receivedAt: "2031-07-01T00:00:00.000Z",
  }));
  const later = [...early, ...shed, retract("blue")] as Item[];
  assert.deepEqual(
    renderUnchanged(later)
      .map(({ file }) => file)
      .sort(),
    ["AIDR-0002-green.md", "AIDR-0003-side.md", "AIDR-0004-early.md"],
  );
});

test("a folder gets every document once, and the tool gives the same one", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "aidr-"));
  t.after(() => rm(root, { recursive: true }));
  const record = new MemoryRecord(
    new LocalFolder(join(root, "record")),
    testRedactor(),
    () => new Date(0),
  );
  for (const { receivedAt: _, ...item } of shed) await record.add(item);
  offline(t);
  const folder = join(root, "decisions");
  assert.equal(await exportTo(folder, await record.items(), "Robin"), 3);
  assert.equal((await readdir(folder)).length, 3);
  await writeFile(join(folder, "own.md"), "");
  await assert.rejects(exportTo(folder, []));

  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, arbiter: "Robin" }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  const ask = (id: string) =>
    client.callTool({ name: "statement_history", arguments: { id, format: "aidr" } });
  const [{ text }] = (await ask("blue")).content as [{ text: string }];
  // The document comes as text, each line marked as the record's. Unmarked, it is the file.
  const [, file = "", marked = ""] =
    /\n\nFILE (\S+), each line marked with "> ":\n(.*)$/s.exec(text) ?? [];
  const markdown = marked.replace(/^> /gm, "");
  assert.match(markdown, /^arbiter: Robin$/m);
  assert.equal(markdown, await readFile(join(folder, file), "utf8"));
  assert.equal((await ask("nope")).isError, true);
});

test("export reports a skipped id and stops before writing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "export-"));
  t.after(() => rm(dir, { recursive: true }));
  const day = join(dir, "items", "2031-04-01");
  await mkdir(day, { recursive: true });
  await writeFile(join(day, "fern.md"), "---\nversion: 2\n---\n\nprivate fragment");
  await assert.rejects(
    promisify(execFile)(process.execPath, ["src/export.ts", join(dir, "out")], {
      env: { ...process.env, GROVEMEMORY_DIR: dir },
    }),
    { code: 1, stderr: /Item fern is newer/ },
  );
  assert.deepEqual(await readdir(dir), ["items"]);
});

test("timed decision exported on its own includes both local timestamps", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "timed-"));
  t.after(() => rm(dir, { recursive: true }));
  offline(t);
  const env = {
    ...process.env,
    GROVEMEMORY_DIR: join(dir, "record"),
    GROVEMEMORY_TIME_ZONE: "America/Los_Angeles",
  };
  const record = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of said("dock", 1, {
    lasts: "until",
    until: "two hours",
    untilAt: "2031-04-01T11:00:00.000Z",
  }))
    await record.add(item);
  await record.finishChanges();
  const helper = new URL("./helpers/export-model.ts", import.meta.url);
  const preload = `import {provider} from "${helper}"; globalThis.fetch = provider();`;
  await promisify(execFile)(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      join(import.meta.dirname, "../src/export.ts"),
      join(dir, "out"),
    ],
    { env },
  );
  const markdown = await readFile(join(dir, "out", "AIDR-0001-dock.md"), "utf8");
  assert.match(markdown, /^- Said: Apr 1, 2031, 2:00 AM PDT\.$/m);
  assert.match(markdown, /^- Lasts: until Apr 1, 2031, 4:00 AM PDT\.$/m);
});

test("renewed hold keeps the previous limit in export as history", () => {
  const items = [
    ...said("dock", 1, { lasts: "until", until: "two hours", untilAt: "2031-04-01T11:00:00.000Z" }),
    ...said("repeat", 2, does("again", "dock", "yes")),
  ];
  const records = Array.from(drafts(items, undefined, "America/Los_Angeles"), (draft) =>
    draft.render(draft.passages.map(({ text }) => text)),
  );
  const markdown = records.find(({ file }) => file.endsWith("-dock.md"))?.markdown ?? "";
  assert.match(markdown, /^- Previous limit: Apr 1, 2031, 4:00 AM PDT\.$/m);
});

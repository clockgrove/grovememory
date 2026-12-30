import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { casesOf, scoreCases } from "../evals/cases.ts";
import { dueBatches } from "../src/acted.ts";
import { heldEntries } from "../src/answers.ts";
import { createBriefs } from "../src/brief.ts";
import { Checker } from "../src/check.ts";
import { dueAgain } from "../src/decide.ts";
import { erase } from "../src/erase.ts";
import { readEvidence, READERS } from "../src/evidence.ts";
import { hitsFrom } from "../src/hits.ts";
import { holding } from "../src/holding.ts";
import type { Item } from "../src/items.ts";
import { createServer } from "../src/mcp.ts";
import { eventsOf, familiesOf } from "../src/noticed.ts";
import { createPage } from "../src/page.ts";
import { createPageData, type DecisionDetail, type Decisions } from "../src/page-data.ts";
import { readPageFiles } from "../src/page-files.ts";
import { madeUp } from "../src/page-made-up.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { Event } from "../src/usage.ts";
import { standings } from "../src/view.ts";
import { day, does, readingOf, said } from "./helpers/items.ts";
import { scripted } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

const origin = "https://memory.example";
const files = await readPageFiles();
const edit = { id: "fix", decision: "birch", text: "Keep the blue jars." };
const addition = { id: "jars", text: "Keep the green jars.", applies: ["kiln"] };
async function start(t: TestContext, redactor = testRedactor()) {
  const folder = await mkdtemp(join(tmpdir(), "owner-"));
  const ready = new Ready(folder);
  const record = new MemoryRecord(
    new LocalFolder(folder),
    redactor,
    undefined,
    undefined,
    ready.changing,
  );
  t.after(async () => {
    await ready.over();
    await rm(folder, { recursive: true });
  });
  const data = createPageData({ ...(await madeUp("none", new Date())), record });
  const page = createPage({ files, data: () => data, identify: async () => ({ owner: true }) });
  const guest = createPage({ files, data: () => data });
  const post = (name: string, body: unknown, who = page, site = origin) =>
    who(
      new Request(origin + "/page/" + name, {
        method: "POST",
        headers: { origin: site, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const get = async <P extends string>(path: P) => {
    const response = await page(new Request(origin + "/page/" + path));
    assert.equal(response.status, 200);
    return response.json() as Promise<P extends "decisions" ? Decisions : DecisionDetail>;
  };
  const save = async (name: string, body: { id: string; [key: string]: unknown }) => {
    const response = await post(name, body);
    assert.equal(response.status, 200);
    assert.deepEqual(
      await response.json(),
      name === "undo" ? { undone: body.id } : { saved: body.id },
    );
  };
  const seed = async (items: Item[]) => {
    for (const { receivedAt: _, ...item } of items) await record.add(item);
  };
  const briefs = createBriefs({ folder, writer: "writer", checker: "check" });
  const hook = async () => {
    await ready.over();
    return (await holding(ready, briefs).list(["kiln"], 8000)).text;
  };
  return { record, post, get, save, seed, briefs, hook, guest, folder };
}
const original = said(
  "birch",
  1,
  { text: "Keep all jars.", words: "only blue", applies: ["kiln"] },
  { text: "only blue" },
);

test("reword reaches tools, history, search and the hook without changing the source", async (t) => {
  const { record, save, get, seed, briefs, hook } = await start(t, new Checker());
  await seed(original);
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, briefs }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  const ask = async (name: string, args: object) => {
    const result = await client.callTool({ name, arguments: { ...args } });
    assert.ok(!result.isError);
    return (result.content as [{ text: string }])[0].text;
  };
  const since = /Cursor: (.+)/.exec(await ask("what_holds", {}))?.[1];
  assert.ok(since);
  assert.match(await hook(), /Keep all jars/);
  await save("reword", edit);
  const row = await get("decision?id=birch");
  assert.deepEqual(
    [row.id, row.sentence, row.words, row.about, row.saidAt, row.previous, row.wording],
    ["birch", edit.text, "only blue", ["kiln"], day(1), ["Keep all jars."], "fix"],
  );
  assert.equal((await get("decisions")).rows[0]?.sentence, edit.text);
  for (const text of [
    await hook(),
    await ask("what_holds", {}),
    await ask("what_holds", { show: "brief", project: "kiln" }),
    await ask("what_changed", { since }),
  ]) {
    assert.ok(text.includes(edit.text), text);
    assert.doesNotMatch(text, /Keep all jars/);
  }
  const exported = await ask("statement_history", { id: "birch", format: "aidr" });
  assert.ok(exported.includes(edit.text));
  assert.match(exported, /written by the person/);
  const history = await ask("statement_history", { id: "birch" });
  assert.match(history, /Keep all jars/);
  assert.ok(history.includes(edit.text));
  assert.equal(hitsFrom(await record.items()).get("birch")?.item.text, edit.text);
  assert.equal((await record.get("birch"))?.text, "Keep all jars.");
});

test("add holds verbatim without a model and later decisions replace or end it", async (t) => {
  const { record, save, seed, hook, briefs, get } = await start(t, new Checker());
  await save("add", addition);
  const everywhere = { id: "lids", text: "Save the lids.", applies: "everywhere" };
  await save("add", everywhere);
  const items = await record.items();
  assert.deepEqual(
    heldEntries(items, { project: "pond" }).entries.map((one) => one.id),
    ["lids"],
  );
  assert.equal((await get("decision?id=jars")).words, addition.text);
  assert.ok((await hook()).includes(addition.text));
  assert.equal((await briefs.of(items, "kiln")).work.sent, 0);
  assert.equal(hitsFrom(items).get("jars")?.item.text, addition.text);
  await seed([
    ...said("new", 2, does("replaces", "jars")),
    ...said("stop", 3, does("ends", "lids")),
  ]);
  const all = standings(await record.items());
  assert.equal(all.get("jars")?.state, "replaced");
  assert.equal(all.get("lids")?.state, "ended");
});

test("both writes validate text, retry once and undo independently", async (t) => {
  const { record, post, save } = await start(t);
  for (const [name, body] of [
    ["add", addition],
    ["reword", { ...edit, decision: "jars" }],
  ] as const) {
    for (const text of ["  ", "a".repeat(2001)]) {
      const result = await post(name, { ...body, text });
      assert.equal(result.status, 400);
      assert.equal(
        ((await result.json()) as { error: string }).error,
        text.length === 2 ? "Write a decision first." : "Use at most 2,000 characters.",
      );
    }
    await save(name, body);
    await save(name, body);
  }
  assert.equal((await record.items()).length, 2);
  const sentence = async () => standings(await record.items()).get("jars")?.decision.text;
  assert.equal(await sentence(), edit.text);
  await save("undo", { id: "fix" });
  assert.equal(await sentence(), addition.text);
  await save("undo", { id: "jars" });
  await save("add", addition);
  assert.equal(await sentence(), undefined);
  assert.equal((await post("add", { ...addition, applies: ["kiln", "pond"] })).status, 400);
  await erase(record, "jars");
  assert.deepEqual(await record.items(), []);
});

test("erasing an addition finishes clearing the hook database before returning", async (t) => {
  const { save, record, hook, folder } = await start(t);
  await save("add", addition);
  assert.ok((await hook()).includes(addition.text));
  const db = new DatabaseSync(join(folder, "holding.db"), { readOnly: true });
  try {
    const entries = db.prepare("SELECT * FROM entry");
    assert.equal(entries.all().length, 1);
    await record.erase(addition.id);
    assert.deepEqual(entries.all(), []);
    assert.deepEqual(db.prepare("SELECT * FROM pending").all(), []);
  } finally {
    db.close();
  }
});

test("only the owner can write and both routes protect private text", async (t) => {
  const seen: string[] = [];
  const local = await start(
    t,
    testRedactor({
      remove: ["Secret Meadow"],
      names: async (text) => {
        seen.push(text);
        return [];
      },
    }),
  );
  const server = await start(t, new Checker());
  for (const where of [local, server]) await where.seed(original);
  for (const [name, body] of [
    ["add", addition],
    ["reword", edit],
  ] as const) {
    const text = "Use Secret Meadow or leaf@kiln.example";
    assert.equal((await server.post(name, body, server.guest)).status, 401);
    assert.equal((await server.post(name, body, undefined, "https://other.example")).status, 403);
    assert.equal((await server.post(name, { ...body, text })).status, 400);
    assert.equal(await server.record.get(body.id), undefined);
    await local.save(name, { ...body, text });
    assert.match(
      (await local.record.get(body.id))?.text ?? "",
      /^Use \[private:\w+\] or \[\w+:\w+\]$/,
    );
  }
  assert.doesNotMatch(seen.join(" "), /Secret Meadow|leaf@/);
});

test("a later reading keeps the corrected decision until undo", async (t) => {
  const { seed, save, record, get } = await start(t);
  const message = "m-birch";
  await seed([...original.slice(0, 1), ...readingOf(message, ["Keep all jars."], true)]);
  const decision = message + "-first-d1";
  await save("reword", { ...edit, decision });
  await seed(
    readingOf(message, ["Keep all jars."]).map((one) =>
      one.kind === "decision" ? { ...one, was: [decision] } : one,
    ),
  );
  assert.deepEqual(
    [...standings(await record.items())].map(([id, s]) => [id, s.decision.text]),
    [[decision, edit.text]],
  );
  assert.equal((await get("decision?id=m-birch-d1")).sentence, edit.text);
  await save("undo", { id: edit.id });
  assert.equal(standings(await record.items()).get("m-birch-d1")?.decision.text, "Keep all jars.");
});

test("wording cases keep the original and seal by message", async (t) => {
  const { seed, save, record } = await start(t);
  await seed([...original, ...said("ash", 2)]);
  await save("reword", edit);
  await save("reword", { ...edit, id: "closed", decision: "ash", text: "Hidden wording." });
  const items = await record.items();
  const result = casesOf(items);
  const [one] = result.practice;
  assert.deepEqual(
    [one?.says, one?.system.text, one?.wording, one?.message.text],
    ["reword", "Keep all jars.", edit.text, "only blue"],
  );
  assert.equal(result.sealed.reword, 1);
  assert.doesNotMatch(JSON.stringify(result), /Hidden wording/);
  assert.equal(scoreCases(items, items).untold, 2);
  await save("undo", { id: "fix" });
  assert.deepEqual(casesOf(await record.items()).practice, []);
});

test("taps change standing independently of owner wording", async (t) => {
  const { seed, save, get, record } = await start(t);
  await seed([
    ...original,
    ...said("other", 1).flatMap((one) =>
      one.kind === "decision" ? [{ ...one, message: "m-birch" }] : [],
    ),
  ]);
  await save("reword", edit);
  const wrong = { id: "reject", decision: "other", says: "wrong", sampled: false };
  await save("tap", wrong);
  assert.deepEqual(dueAgain(await record.items())[0]?.again.kept, [edit.text]);
  await save("tap", { ...wrong, id: "reject-birch", decision: "birch" });
  const row = await get("decision?id=birch");
  assert.deepEqual(
    [row.state, row.sentence, row.previous],
    ["withdrawn", edit.text, ["Keep all jars."]],
  );
  await save("undo", { id: "reject-birch" });
  assert.equal((await get("decision?id=birch")).listed, true);
});

test("a combined reading keeps both owner sentences", async (t) => {
  const { seed, save, record } = await start(t);
  const message = "m-birch";
  const first = "m-birch-first-d1";
  const second = "m-birch-first-d2";
  await seed([...original.slice(0, 1), ...readingOf(message, ["Jars.", "Lids."], true)]);
  await save("reword", { ...edit, decision: first });
  await save("reword", { id: "second", decision: second, text: "Keep lids." });
  await seed(
    readingOf(message, ["Keep both."]).map((one) =>
      one.kind === "decision" ? { ...one, was: [first, second] } : one,
    ),
  );
  const items = await record.items();
  for (const order of [items, items.toReversed()]) {
    assert.deepEqual(
      [...standings(order).values()].map(({ decision }) => [decision.id, decision.text]),
      [
        [first, edit.text],
        [second, "Keep lids."],
      ],
    );
  }
});

test("usage judges owner sentences and follows replacements of additions", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(1)) });
  const { save, seed, record } = await start(t);
  await seed(original);
  await save("reword", edit);
  await save("add", addition);
  await seed(said("reply", 3, {}, { session: "b", answering: "I discarded them." }).slice(0, 1));
  const event = Event.parse({
    at: day(2),
    kind: "told",
    source: "hook",
    v: 1,
    session: "b",
    on: "SessionStart",
    messages: [],
    characters: 1,
    left: 0,
    decisions: ["birch", "jars"],
  });
  const [batch] = dueBatches(
    [
      ...(await record.items()),
      {
        kind: "extract",
        id: "extract-test",
        session: "b",
        saidAt: day(3),
        receivedAt: day(3),
        until: day(3),
        messages: [],
        decisions: ["birch", "jars"],
        text: "I discarded them.",
      },
    ],
    [event],
    day(4),
  );
  assert.deepEqual(
    batch?.asked.map(({ of }) => of.text),
    [edit.text, addition.text],
  );
  t.mock.timers.setTime(Date.parse(day(4)));
  await seed(said("new", 4, does("replaces", "jars")));
  const items = await record.items();
  assert.equal(standings(familiesOf(items)("jars").items).get("jars")?.state, "replaced");
  assert.deepEqual(
    eventsOf(items).flatMap((one) => (one.kind === "decision_ended" ? [one.decision] : [])),
    ["jars"],
  );
});

test("evidence checks the current sentence for both kinds of decision", async (t) => {
  const { save, seed, record } = await start(t);
  await seed(original);
  await save("reword", edit);
  await save("add", addition);
  await seed([
    ...said("maybe", 2, {
      lasts: "leaning",
      does: [...does("replaces", "birch").does, ...does("ends", "jars").does],
    }),
    ...said("next", 3, {}, { answering: "I recycled them." }).slice(0, 1),
  ]);
  const { models, asked } = scripted({
    writes: {},
    shows: { maybe: ["taken up", "I recycled them.", "Recycle them."] },
    answers: { [READERS.checker]: "no", [READERS.third]: "no" },
  });
  await readEvidence(record, models, { now: day(9) });
  const claims = asked.find((one) => one.what === "check")?.input.claims;
  assert.deepEqual(
    claims?.map((one: { earlier: { says: string } }) => one.earlier.says),
    [edit.text, addition.text],
  );
  const all = standings(await record.items());
  assert.deepEqual(
    ["birch", "jars"].map((id) => all.get(id)?.state),
    ["holds", "holds"],
  );
});

test("taps and wordings on additions make no evaluation cases", async (t) => {
  const { save, record } = await start(t);
  await save("add", addition);
  await save("tap", { id: "keep", decision: "jars", says: "still true", sampled: true });
  await save("reword", { ...edit, decision: "jars" });
  const items = await record.items();
  assert.deepEqual(casesOf(items), casesOf([]));
  assert.deepEqual(scoreCases(items, []), scoreCases([], []));
});

test("erase names a surviving addition linked to the erased message", async (t) => {
  const { save, seed, record } = await start(t);
  await save("add", addition);
  await seed(said("new", 2, does("replaces", "jars")));
  assert.deepEqual((await erase(record, "m-new")).near, ["jars"]);
});

test("retries must match the saved sentence after redaction", async (t) => {
  const { save, post, record } = await start(t, testRedactor({ remove: ["Secret Meadow"] }));
  for (const [name, body] of [
    ["add", addition],
    ["reword", { ...edit, decision: "jars" }],
  ] as const) {
    const sent = { ...body, text: "Use Secret Meadow." };
    await save(name, sent);
    await save(name, sent);
    assert.equal((await post(name, body)).status, 409);
    assert.match((await record.get(body.id))?.text ?? "", /^Use \[private:\w+\]\.$/);
  }
});

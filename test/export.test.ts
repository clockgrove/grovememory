import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parse } from "yaml";
import { exportTo } from "../src/export.ts";
import { createServer } from "../src/mcp.ts";
import { offline, unchanged } from "./helpers/export-model.ts";
import { does, retract, said } from "./helpers/items.ts";
import { recordOf } from "./helpers/record.ts";

async function destination(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "export-"));
  t.after(() => rm(dir, { recursive: true }));
  return dir;
}

const items = said(
  "door",
  1,
  {
    text: "Keep the damn door shut.",
    words: "damn it,\nkeep it damn shut",
    accepted: "Close that damn\ndoor?",
    missing: "Which damn door",
  },
  { text: "Now damn it,\nkeep it damn shut!", answering: "Which damn one?" },
);

test("output: prose keeps its meaning and only marked gaps change quoted words", async (t) => {
  const dir = await destination(t);
  // Scripted judgement, including a replacement that must never enter a quote.
  offline(t, (passages) => ({
    reviews: passages.map(({ index, kind, text }) => ({
      index,
      parts: text
        .split(/(damn)/)
        .filter(Boolean)
        .map((text) => ({
          text,
          replacement: text === "damn" ? (kind === "quote" ? "invented" : "") : null,
        })),
    })),
  }));
  const before = structuredClone(items);
  assert.equal(await exportTo(dir, items), 1);
  assert.deepEqual(items, before);
  const file = await readFile(join(dir, "AIDR-0001-door.md"), "utf8");
  assert.doesNotMatch(file, /damn|invented|exact words|whole message/);
  assert.equal(parse(file.split("---")[1] ?? "").title, "Keep the door shut.");
  for (const part of [
    "# AIDR-0001: Keep the door shut.",
    "- decision: Keep the door shut.",
    "- Not known: Which door.",
    "> […] it,\n> keep it […] shut",
    "> Now […] it,\n> keep it […] shut!",
    "> Which […] one?",
    "- summary: Close that […] door?",
    "> Close that […]\n> door?",
  ])
    assert.ok(file.includes(part), part);
});

test("output: a mismatched quote stops the batch before any file is written", async (t) => {
  const dir = await destination(t);
  let first = true;
  offline(t, (passages) => {
    if (first) {
      first = false;
      return unchanged(passages);
    }
    return {
      reviews: passages.map(({ index, kind }) => ({
        index,
        parts: kind === "quote" ? [{ text: "other", replacement: "" }] : [],
      })),
    };
  });
  await assert.rejects(exportTo(dir, [...said("first", 1), ...items]), /account for/);
  assert.deepEqual(await readdir(dir), []);
});

test("selection: only the standing decision and its linked order reach the model", async (t) => {
  const dir = await destination(t);
  const calls: string[][] = [];
  offline(t, (passages) => {
    calls.push(passages.map((p) => p.text));
    return unchanged(passages);
  });
  const skipped = [
    ...said("maybe", 3, { lasts: "leaning" }),
    ...said("other", 4, { lasts: "once" }),
    ...said("gone", 5),
    retract("gone"),
  ];
  assert.equal(await exportTo(dir, skipped), 0);
  assert.deepEqual(calls, []);
  assert.equal(
    await exportTo(dir, [
      ...skipped,
      ...said("keep", 1, {}, { title: "private detail" }),
      ...said("stop", 2, { lasts: "once", ...does("ends", "keep", "yes") }),
    ]),
    2,
  );
  assert.deepEqual(calls, [
    ["keep", "keep", "stop"],
    ["stop", "stop"],
  ]);
});

test("sessions: history and its AIDR view retain the person's words without model calls", async (t) => {
  const record = await recordOf(...items);
  let calls = 0;
  offline(t, (passages) => {
    calls++;
    return unchanged(passages);
  });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(() => client.close());
  for (const format of ["history", "aidr"]) {
    const reply = await client.callTool({
      name: "statement_history",
      arguments: { id: "door", format },
    });
    const [{ text }] = reply.content as [{ text: string }];
    assert.match(text, /Keep the damn door shut\./);
    assert.match(text, /damn it,\n[ >]+keep it damn shut/);
  }
  assert.equal(calls, 0);
});

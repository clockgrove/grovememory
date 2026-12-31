import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import { ownerHistory } from "../src/past-owner.ts";
import { clock } from "../src/past.ts";
import { day } from "./helpers/items.ts";
import { home } from "./helpers/setup.ts";

test("owner history separates passage parts and shows both typed lists newest first", async (t) => {
  const { logs, settings, env } = await home(t);
  const options = { ...env, GROVEMEMORY_TIME_ZONE: "UTC" };
  const local = clock("UTC");
  const short = "Should we keep the satin finish or the cobalt?";
  const bowls =
    "For the breakfast bowls we fired yesterday, should we keep the satin finish or go with the cobalt?";
  const late = "Sample ".repeat(45) + "Satin or\ncobalt?";
  const messages = [short, "Keep satin.", bowls, "Keep both.", late, "Choose blue."];
  const sessionId = "kiln";
  const rows = [
    { type: "custom-title", sessionId, customTitle: "Cobalt" },
    ...messages.map((text, i) => ({
      uuid: "u" + i,
      sessionId,
      timestamp: day(i + 1),
      origin: { kind: "human" },
      type: i % 2 ? "user" : "assistant",
      message: { content: i % 2 ? text : [{ type: "text", text }] },
    })),
  ];
  await mkdir(join(logs, "pots"), { recursive: true });
  await mkdir(settings, { recursive: true });
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
  await scanHistory({
    roots: [logs],
    settings,
    record: env.GROVEMEMORY_DIR,
    readers: 1,
    projects: {},
  });

  const search = (query: string) => ownerHistory(options, new URLSearchParams({ query }));
  const { lists } = await search("cobalt");
  assert.ok(lists);
  const [named, typed, agents] = lists;
  assert.ok(named && typed && agents);
  assert.equal(named.label, "Newest typed in matching sessions (newest first)");
  assert.equal(typed.label, "Person typed (newest first)");
  for (const list of [named, typed]) {
    assert.deepEqual(
      list.entries.map(({ text }) => text),
      ["Choose blue.", "Keep both.", "Keep satin."],
    );
  }
  assert.deepEqual(
    typed.entries.map(({ answer }) => answer),
    [
      `Answering ${local(day(5))}: […]${"Sample ".repeat(7)}Satin or cobalt?`,
      `Answering ${local(day(3))}: ${bowls}`,
      `Answering ${local(day(1))}: ${short}`,
    ],
  );
  const question = agents.entries.find(({ number }) => number === 1);
  assert.equal(question?.text, short);
  assert.equal(question?.follow, `Next typed #2 ${local(day(2))}\nKeep satin.`);

  const blue = await search("blue");
  assert.equal(
    blue.lists?.[0]?.entries[0]?.answer,
    `Answering ${local(day(5))}: ${late.replace("\n", " ")}`,
  );
  const opened = await ownerHistory(options, new URLSearchParams({ entry: "6" }));
  assert.deepEqual(
    opened.session?.entries.map(({ text }) => text),
    messages,
  );
  assert.equal(opened.session?.entries.at(-1)?.answer, `Answering ${local(day(5))}: ${late}`);
});

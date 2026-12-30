import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { changeEntries, finder, heldEntries, historyEntries } from "../src/answers.ts";
import { writeDecisions } from "../src/decide.ts";
import { previewHistory } from "../src/dream.ts";
import { hitsFrom } from "../src/hits.ts";
import { look } from "../src/hook.ts";
import { openRecord } from "../src/open.ts";
import { reread } from "../src/reread.ts";
import { threadsOf } from "../src/threads.ts";
import { day, does, late, said } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { TEST_KEY, testRedactor } from "./helpers/redactor.ts";

const opening = "Run the nightly job.";
const other = "Check the orchard gates.";

async function folders(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "script-"));
  const settings = join(root, "settings");
  const logs = join(root, "logs");
  await mkdir(settings);
  await mkdir(logs);
  const env = { GROVEMEMORY_DIR: join(root, "record"), GROVEMEMORY_CONFIG_DIR: settings };
  const previous = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(root, { recursive: true });
  });
  const configure = (text = `# jobs\r\n\r\n${opening}\r\n${other}\r\n`) =>
    writeFile(join(settings, "not-mine"), text);
  const type = (...messages: string[]) =>
    writeFile(
      join(logs, "shed.jsonl"),
      messages
        .map(
          (content, i) =>
            JSON.stringify({
              type: "user",
              uuid: `u${i}`,
              sessionId: "shed",
              isSidechain: false,
              timestamp: new Date(Date.now() + 1000 + i).toISOString(),
              origin: { kind: "human" },
              promptSource: i ? "queued" : "typed",
              message: { content },
            }) + "\n",
        )
        .join(""),
    );
  await type();
  const news = async () => {
    const result = await look(
      { session_id: "gate", hook_event_name: "UserPromptSubmit" },
      [logs],
      settings,
      async () => testRedactor(),
    );
    await result?.saved();
    return result;
  };
  return { logs, settings, env, configure, type, news };
}

test("script openings stay out of the hook and history", async (t) => {
  const { logs, configure, type, news } = await folders(t);
  const long = "Check each tree. ".repeat(260);
  await configure(`# jobs\r\n\r\n${opening}\r\n${other}\r\n${long}\r\n`);
  await news();
  await type(` \t\n${opening} Start now.`, other, "Leave it green.", long);
  const result = await news();
  assert.deepEqual(result?.told, ["claude-u2"]);
  assert.ok(result?.text.includes("Leave it green."));
  assert.ok(!result.text.includes(opening) && !result.text.includes(other));
  assert.equal((await previewHistory(logs))().steps[0]?.waiting, 1);
});

test("quoted openings and later mentions remain the person's words", async (t) => {
  const { logs, configure, type, news } = await folders(t);
  await configure();
  await news();
  await type(`"${opening}"`, `I disagree. ${opening}`, `> ${other}`);
  assert.deepEqual((await news())?.told, ["claude-u0", "claude-u1", "claude-u2"]);
  assert.equal((await previewHistory(logs))().steps[0]?.waiting, 3);
});

test("a short opening names its physical line and a missing file excludes nothing", async (t) => {
  const { logs, configure, type } = await folders(t);
  await type(opening);
  assert.equal((await previewHistory(logs))().steps[0]?.waiting, 1);
  await configure(`# jobs\n\n${opening}\n  ${"🌱".repeat(19)}  `);
  await assert.rejects(previewHistory(logs), /not-mine.*line 4.*20/);
});

test("script reread withdraws words and decisions and restores both replaced and ended choices", async (t) => {
  const { env, settings, configure } = await folders(t);
  await configure();
  await writeFile(join(settings, "key"), TEST_KEY.toString("hex"), { mode: 0o600 });
  const record = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of [...said("oak", 1), ...said("ash", 2)])
    await record.add(item);
  const message = "m-pine";
  const words = `  ${opening} Use pine.`;
  const decision = {
    words,
    lasts: "standing" as const,
    holdsBack: false,
    applies: "everywhere" as const,
    does: [...does("replaces", "oak", "yes").does, ...does("ends", "ash", "yes").does],
  };
  await record.add({ id: message, kind: "message", session: "a", saidAt: day(3), text: words });
  await record.add({
    id: "m-pine-r",
    kind: "reading",
    message,
    by: "reader",
    saidAt: late.saidAt,
    text: "",
    decisions: [{ ...decision, sentence: "Use pine." }],
  });
  await record.add({
    id: "m-pine-d1",
    kind: "decision",
    message,
    saidAt: day(3),
    text: "Use pine.",
    ...decision,
  });
  await record.add({
    id: "fixed",
    kind: "wording",
    of: "m-pine-d1",
    saidAt: late.saidAt,
    text: "Use pine for the gate.",
  });
  await record.finishChanges();
  const before = await record.items();
  const held = (items: typeof before) =>
    heldEntries(items)
      .entries.map(({ id }) => id)
      .sort();
  assert.deepEqual(held(before), ["m-pine-d1"]);
  const output: object[] = [];
  const refuse = async (): Promise<never> => assert.fail("opened models or search");
  const run = (...args: string[]) =>
    reread([...args, "m-pine"], undefined, (value) => output.push(value), refuse, refuse);
  await run();
  assert.deepEqual(output, [{ scripts: ["m-pine"], estimatedUsd: 0 }]);
  assert.deepEqual(held(await record.items()), ["m-pine-d1"]);
  await run("--apply");
  await run("--apply");
  const items = await record.items();
  assert.equal(items.length, before.length + 1);
  assert.deepEqual(held(items), ["ash", "oak"]);
  assert.throws(() => historyEntries(items, "m-pine-d1"));
  assert.deepEqual(
    historyEntries(items, "oak").map(({ id }) => id),
    ["oak"],
  );
  const ids = ["m-pine", "m-pine-d1"];
  const search = finder(items);
  for (const id of ids) {
    assert.equal(hitsFrom(items).has(id), false);
    assert.equal(search.keep(id), false);
  }
  assert.deepEqual(search.found(ids).entries, []);
  assert.deepEqual(
    threadsOf(items).flatMap(({ messages }) => messages.map(({ id }) => id)),
    ["m-oak", "m-ash"],
  );
  const now = day(4);
  const changes = changeEntries({ items: before, now }, { items, now });
  assert.doesNotMatch(JSON.stringify(changes), /pine/);
});

test("script reread preserves reply boundaries for the finder and writer", async (t) => {
  const { env } = await folders(t);
  const record = openRecord(env, testRedactor());
  const first = "Keep the fence green.";
  const reply = "I will use green.";
  const unrelated = "The nightly job finished.";
  await record.add({ kind: "message", id: "first", session: "a", saidAt: day(1), text: first });
  await record.add({
    kind: "message",
    id: "script",
    session: "a",
    saidAt: day(2),
    text: opening,
    answering: reply,
  });
  await record.add({
    kind: "message",
    id: "last",
    session: "a",
    saidAt: day(3),
    text: "Thank you.",
    answering: unrelated,
  });
  await record.add({
    kind: "reading",
    id: "withdraw",
    message: "script",
    by: "not-mine",
    decisions: [],
    text: "",
    saidAt: day(4),
  });
  const { models, asked } = scripted({ writes: { [first]: [{}] } });
  await writeDecisions(record, search, models);
  const found = asked.find((one) => one.what === "find" && one.input.message === first)?.input;
  assert.equal(found.reply, reply);
  assert.equal(found.next, undefined);
  assert.equal(
    asked.find((one) => one.what === "find" && one.input.message === "Thank you.")?.input.answering,
    unrelated,
  );
  await writeDecisions(record, search, models, { selected: ["first"] });
  const thread = asked.findLast((one) => one.what === "write")?.input.thread;
  assert.deepEqual(
    thread.map((one: { person?: string; session?: string }) => one.person ?? one.session),
    [first, reply],
  );
  assert.equal(JSON.stringify(asked).includes(opening), false);
});

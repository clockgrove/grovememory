import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect } from "../src/connect.ts";
import { copyIn, find, messagesAfter, messagesIn, projectsOf } from "../src/logs.ts";
import { saveMessages } from "../src/save-logs.ts";
import { createSaver } from "../src/saving.ts";
import { feedRun } from "./helpers/feed.ts";

const at = (minute: number) => Date.UTC(2031, 3, 1, 10, minute);
const row = (n: number, type: string, data: object) =>
  JSON.stringify({ type, id: "event-" + n, timestamp: new Date(at(n)), data }) + "\n";
const start = (n: number, sessionId: string, cwd?: string) =>
  row(n, "session.start", { sessionId, context: { cwd } });
const typed = (n: number, content: string) =>
  row(n, "user.message", { clientTurnId: "turn-" + n, content });
const fork = (n: number, of: string, to: string) =>
  row(n, "session.info", {
    infoType: "fork",
    message: `Forked from "Plums 🌱" (${of}) as "Plums 🌱 (fork)" (${to}).`,
  });

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "grove-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const logs = join(home, "session-state");
  const path = (id: string) => join(logs, id, "events.jsonl");
  const append = async (id: string, rows: string) => {
    await mkdir(dirname(path(id)), { recursive: true });
    await appendFile(path(id), rows);
  };
  return { home, logs, path, append };
}

test("Copilot preserves projects in either order across folder changes", async (t) => {
  const { home, path, append } = await fixture(t);
  const garden = join(home, "garden");
  const orchard = join(home, "orchard");
  for (const cwd of [garden, orchard]) execFileSync("git", ["init", "-q", cwd]);
  const copies =
    typed(1, "Plant.") + row(2, "session.context_changed", { cwd: orchard }) + typed(3, "Water.");
  await append("tree", start(0, "tree", garden) + copies);
  await append(
    "leaf",
    start(4, "leaf", orchard) + copies + fork(5, "tree", "leaf") + typed(6, "Pick."),
  );
  for (const ids of [
    ["tree", "leaf"],
    ["leaf", "tree"],
  ]) {
    const parts = ids.map((id) => ({ path: path(id), from: 0, start: 0 }));
    const messages = await Array.fromAsync(
      find(parts, {}, () => {}),
      ({ message }) => [message.text, message.project],
    );
    assert.deepEqual(messages, [
      ["Plant.", "garden"],
      ["Water.", "orchard"],
      ["Pick.", "orchard"],
    ]);
  }
});

test("Copilot keeps the fork project when a tail read misses a folder change", async (t) => {
  const { home, path, append } = await fixture(t);
  const garden = join(home, "garden");
  const orchard = join(home, "orchard");
  for (const cwd of [garden, orchard]) execFileSync("git", ["init", "-q", cwd]);
  const copies =
    row(1, "session.context_changed", { cwd: orchard }) +
    row(2, "assistant.message", { content: "x".repeat(1 << 22) }) +
    typed(3, "Water.");
  await append("tree", start(0, "tree", garden) + copies);
  await append("leaf", start(4, "leaf", orchard) + copies + fork(5, "tree", "leaf"));
  assert.deepEqual(await projectsOf(path("leaf"), orchard), ["orchard"]);
});

test("Copilot skips outgoing notices newer than the fork start", async (t) => {
  const { logs, append } = await fixture(t);
  await append(
    "leaf",
    start(2, "leaf") +
      typed(1, "Plant.") +
      row(3, "session.info", {
        infoType: "fork",
        message: 'Forked this session into "Plums (fork)" (leaf).',
      }) +
      fork(4, "tree", "leaf") +
      typed(5, "Pick."),
  );
  const messages = await messagesIn([logs], { allows: (id) => id !== "tree" });
  assert.deepEqual(
    messages.map((m) => m.text),
    ["Pick."],
  );
});

test("Copilot requires full fork IDs and a matching direct destination", async (t) => {
  const { path, append } = await fixture(t);
  await append("rose", start(0, "rose"));
  for (const [id, message] of [
    ["bud", 'Forked from "Plums" (ro…)'],
    ["twig", 'Forked from "Plums" (rose).'],
    ["leaf", 'Forked from "Plums" (ro...) as "Branch" (leaf).'],
    ["root", 'Forked from "Plums" (rose) as "Branch" (bud).'],
  ] as const) {
    await append(id, start(2, id) + row(3, "session.info", { infoType: "fork", message }));
    assert.equal(await copyIn(path(id)), undefined);
  }
});

test("Copilot saves each fork segment under its own switch in either order", async (t) => {
  const { logs, path, append } = await fixture(t);
  const long = "Plant plums. ".repeat(330);
  const original = typed(1, long) + typed(3, "Leave out.") + typed(5, "Keep pears.");
  const branch = fork(7, "tree", "branch") + typed(8, "Water them.");
  const leaf = fork(10, "branch", "leaf") + typed(11, "Add mulch.");
  await append("leaf", start(9, "leaf"));
  const { run, record } = await feedRun(t, { folders: [logs] });
  const toggle = (id: string, n: number, on: boolean) =>
    run.local.apply([{ id, revision: String(n), on }], at(n));
  await toggle("tree", 2, false);
  await toggle("tree", 4, true);
  await toggle("leaf", 4, false);
  const saver = createSaver(run, {
    read: () => {},
    interrupt: () => false,
    requestRound: () => {},
  });
  t.after(saver.stop);
  const grow = async (rows: string) => {
    await append("leaf", rows);
    saver.changed(path("leaf"));
    await saver.over();
  };
  const saved = async () =>
    (await record.items())
      .filter((m) => m.kind === "message")
      .sort((a, b) => a.saidAt.localeCompare(b.saidAt));
  const summary = (messages: { session: string; text: string }[]) =>
    messages.map((m) => [m.session, m.text.slice(0, 12)]);
  const expected = [
    ["tree", "Plant plums."],
    ["tree", "Keep pears."],
    ["branch", "Water them."],
  ];
  await grow(original);
  assert.deepEqual(await saved(), []);
  await grow(branch);
  assert.equal(await copyIn(path("leaf")), undefined);
  assert.deepEqual(summary(await saved()), expected.slice(0, 2));
  await grow(leaf);
  const messages = await saved();
  assert.deepEqual(summary(messages), expected);
  assert.equal((await copyIn(path("leaf")))?.of, "branch");
  const checkPointer = async (pointer?: string) => {
    const match = /^Copilot session (\w+), byte (\d+)$/.exec(pointer ?? "");
    assert.ok(match);
    const bytes = await readFile(path(match[1]!));
    const offset = Number(match[2]);
    assert.equal(
      JSON.parse(bytes.toString("utf8", offset, bytes.indexOf(10, offset))).data.content,
      long,
    );
  };
  await checkPointer(messages[0]?.pointer);
  const options = { allows: run.local.allows };
  assert.deepEqual(summary(await messagesIn([logs], options)), expected);
  await connect(run.options.settings, "leaf", true);
  await toggle("leaf", 12, true);
  await toggle("tree", 13, false);
  await append("leaf", typed(16, "More."));
  assert.deepEqual(summary(await messagesAfter(path("leaf"), 0)), [
    ["leaf", "Add mulch."],
    ["leaf", "More."],
  ]);
  await append("branch", start(5, "branch") + original + branch);
  await append(
    "tree",
    start(0, "tree") +
      original +
      row(7, "session.info", {
        infoType: "fork",
        message: 'Forked this session into "Plums (fork)" (branch).',
      }),
  );
  assert.equal(await copyIn(path("tree")), undefined);
  const order = ["tree", "branch", "leaf"];
  const idsByOrder: string[][] = [];
  for (const ids of [order, order.toReversed()]) {
    const parts = ids.map((id) => ({ path: path(id), from: 0, start: 0 }));
    const rows = await Array.fromAsync(
      find(parts, options, () => {}),
      ({ message }) => message,
    );
    assert.deepEqual(summary(rows), [...expected, ["leaf", "More."]]);
    idsByOrder.push(rows.map((m) => m.id));
    await checkPointer(rows[0]?.pointer);
    assert.equal((await saveMessages(record, rows.values())).added, ids === order ? 1 : 0);
  }
  assert.deepEqual(idsByOrder[0], idsByOrder[1]);
});

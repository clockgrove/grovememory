import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { connect, isConnected } from "../src/connect.ts";
import { copyIn, messagesIn, sessionOfLog } from "../src/logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { saveCopy, saveMessages } from "../src/save-logs.ts";
import { createSaver } from "../src/saving.ts";
import { LocalFolder } from "../src/storage.ts";
import { feedRun } from "./helpers/feed.ts";
import { testRedactor } from "./helpers/redactor.ts";

const at = (n: number) => new Date(Date.UTC(2031, 3, n, 10)).toISOString();
const event = (n: number, payload: object) => ({ timestamp: at(n), type: "event_msg", payload });
const ask = (n: number, message: string) => event(n, { type: "user_message", message });
const answer = (n: number, message: string) => event(n, { type: "agent_message", message });
const turn = (n: number, start = n) =>
  event(n, { type: "task_started", started_at: Date.parse(at(start)) / 1000 });
const prompt = {
  type: "user.message",
  id: "plum",
  timestamp: at(1),
  data: { content: "Plant plums.", clientTurnId: "first" },
};
const info = (message: string) => ({
  type: "session.info",
  timestamp: at(2),
  data: { infoType: "fork", message },
});
/** What Copilot writes in a fork, and in its original. A title can hold anything. */
const marker = (of: string, id: string) =>
  info(`Forked from "Plant (red) "plums"" (${of}) as "Plant (red) "plums" (fork)" (${id}).`);
const leaving = (id: string) =>
  info(`Forked this session into "Plant (red) "plums" (fork)" (${id}).`);

async function garden(t: TestContext, pilot = false) {
  const home = await mkdtemp(join(tmpdir(), "fruit-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const logs = join(home, pilot ? "session-state" : "sessions");
  const settings = join(home, "settings");
  const path = (id: string) =>
    pilot
      ? join(logs, id, "events.jsonl")
      : join(
          logs,
          "2031",
          "04",
          id === "tree" ? "01" : "02",
          `rollout-2031-04-02T10-00-00-${id}.jsonl`,
        );
  const append = async (id: string, ...rows: object[]) => {
    await mkdir(dirname(path(id)), { recursive: true });
    await appendFile(path(id), rows.map((row) => JSON.stringify(row) + "\n").join(""));
  };
  const start = async (id: string, of?: string, legacy = false) => {
    const timestamp = at(of ? 2 : 1);
    if (pilot)
      return append(
        id,
        { type: "session.start", timestamp, data: { sessionId: id, context: {} } },
        prompt,
        ...(of ? [marker(of, id)] : []),
      );
    const history =
      of && !legacy
        ? {
            forked_from_ordinal_exclusive: 4,
            history_base: {
              thread_id: of,
              end_ordinal_exclusive: 4,
              end_byte_offset: (await stat(path(of))).size,
            },
          }
        : {};
    await append(id, {
      type: "session_meta",
      timestamp,
      payload: { timestamp, id, source: "cli", forked_from_id: of, ...history },
    });
  };
  await start("tree");
  if (!pilot)
    await append("tree", turn(1), ask(1, "Plant plums."), answer(1, "Try the sunny plot 🌱."));
  const connected = (id: string, folder = settings) =>
    isConnected(
      folder,
      { session_id: id, copilot: pilot, transcript_path: pilot ? undefined : path(id) },
      [logs],
    );
  return { home, settings, logs, path, start, append, connected };
}

for (const agent of ["Codex", "Copilot"]) {
  const pilot = agent === "Copilot";
  test(`${agent} first prompt continues the original news cursor`, async (t) => {
    const { home, settings, logs, path, start, append } = await garden(t, pilot);
    const other = join(home, "other");
    await mkdir(other);
    const news = (id: string, content: string) =>
      appendFile(
        join(other, "barn.jsonl"),
        JSON.stringify({
          type: "user",
          sessionId: "barn",
          uuid: id,
          timestamp: new Date(Date.now() + 1000).toISOString(),
          origin: { kind: "human" },
          message: { content },
        }) + "\n",
      );
    const run = (id: string, opening = false) =>
      execFileSync(process.execPath, ["src/grovememory.ts", "hook", other, logs], {
        env: {
          HOME: home,
          PATH: process.env.PATH,
          GROVEMEMORY_CONFIG_DIR: settings,
          ...(pilot
            ? { GROVEMEMORY_COPILOT_EVENT: opening ? "sessionStart" : "userPromptSubmitted" }
            : {}),
        },
        input: JSON.stringify({
          cwd: home,
          ...(pilot
            ? { sessionId: id }
            : { session_id: id, transcript_path: path(id), hook_event_name: "UserPromptSubmit" }),
        }),
        encoding: "utf8",
      });
    await connect(settings, "tree", true);
    run("tree");
    await news("old", "Paint the gate.");
    assert.match(run("tree"), /Paint the gate/);
    await start("twig", "tree");
    if (!pilot) await append("tree", turn(2), ask(2, "Move the fence."));
    await news("new", "Trim the hedge.");
    if (pilot) assert.equal(run("twig", true), "");
    const first = run("twig");
    assert.match(first, /Trim the hedge/);
    if (!pilot) assert.match(first, /Move the fence/);
    assert.doesNotMatch(first, /Paint the gate|Plant plums/);
    assert.doesNotMatch(run("twig"), /Trim the hedge/);
  });

  test(`${agent} nearest explicit switch wins across two forks`, async (t) => {
    const { start, settings, connected } = await garden(t, pilot);
    await connect(settings, "tree", false);
    await start("twig", "tree");
    await start("leaf", "twig");
    assert.equal(await connected("leaf"), false);
    await connect(settings, "tree", true);
    assert.equal(await connected("leaf"), true);
    await connect(settings, "twig", false);
    assert.equal(await connected("leaf"), false);
    await connect(settings, "leaf", true);
    assert.equal(await connected("leaf"), true);
    await connect(settings, "twig", true);
    await connect(settings, "leaf", false);
    assert.equal(await connected("leaf"), false);
  });

  test(`${agent} feeder keeps live origins and bypasses a missing fork`, async (t) => {
    const { logs, start, path, connected } = await garden(t, pilot);
    await start("twig", "tree");
    await start("leaf", "twig");
    const { run } = await feedRun(t, { folders: [logs] });
    const { settings } = run.options;
    await connect(settings, "tree", true);
    assert.equal(await connected("leaf", settings), true);
    await rm(path("twig"));
    const saver = createSaver(run, {
      read: () => {},
      interrupt: () => false,
      requestRound: () => {},
    });
    t.after(saver.stop);
    saver.changed();
    await saver.over();
    const origins = join(settings, "origins");
    assert.deepEqual(await readdir(origins), ["leaf"]);
    assert.equal(await readFile(join(origins, "leaf"), "utf8"), "tree");
  });
}

test("Codex edits reference history without creating an origin", async (t) => {
  const { path, append } = await garden(t);
  await append("tree_edit", {
    type: "session_meta",
    timestamp: at(2),
    payload: {
      id: "tree",
      source: "cli",
      timestamp: at(2),
      history_base: { thread_id: "tree", end_byte_offset: (await stat(path("tree"))).size },
    },
  });
  assert.equal(await copyIn(path("tree_edit")), undefined);
  assert.equal(await sessionOfLog(path("tree_edit")), "tree");
});

test("Codex fork edits preserve the original shared cutoff", async (t) => {
  const { path, start, append } = await garden(t);
  await start("twig", "tree");
  await append("tree", turn(3), ask(3, "Move the fence."));
  await append("twig", turn(4), ask(4, "Where?"), answer(4, "By the gate."));
  for (const [id, previous, rollout, day] of [
    ["twig_first", "twig", "twig", 5],
    ["twig_second", "twig_first", "first", 6],
  ] as const) {
    await append(
      id,
      {
        type: "session_meta",
        timestamp: at(day),
        payload: {
          id: "twig",
          source: "cli",
          timestamp: at(day),
          forked_from_id: "tree",
          history_base: { thread_id: rollout, end_byte_offset: (await stat(path(previous))).size },
        },
      },
      turn(day),
      ask(day, "How wide?"),
    );
    assert.deepEqual(await copyIn(path(id)), { session: "twig", of: "tree", until: at(1) });
  }
});

test("Codex follows the edited rollout for a fork reply", async (t) => {
  const { path, append, logs } = await garden(t);
  await append(
    "tree_edit",
    {
      type: "session_meta",
      timestamp: at(2),
      payload: { id: "tree", source: "cli", timestamp: at(2) },
    },
    turn(2),
    ask(2, "Plant apples?"),
    answer(2, "Use the west wall."),
  );
  await append(
    "twig",
    {
      type: "session_meta",
      timestamp: at(3),
      payload: {
        id: "twig",
        source: "cli",
        timestamp: at(3),
        forked_from_id: "tree",
        history_base: { thread_id: "edit", end_byte_offset: (await stat(path("tree_edit"))).size },
      },
    },
    turn(4),
    ask(4, "How far apart?"),
  );
  const messages = await messagesIn([logs]);
  assert.equal(messages.find((m) => m.session === "twig")?.answering, "Use the west wall.");
  assert.deepEqual(await copyIn(path("twig")), { session: "twig", of: "tree", until: at(2) });
});

test("Copilot nearest explicit switch follows the last of two fork markers", async (t) => {
  const { settings, path, start, append, connected } = await garden(t, true);
  await start("twig", "tree");
  const next = {
    ...prompt,
    id: "pear",
    timestamp: at(3),
    data: { content: "Plant pears.", clientTurnId: "second" },
  };
  await append("twig", next);
  await append(
    "leaf",
    { type: "session.start", timestamp: at(4), data: { sessionId: "leaf", context: {} } },
    prompt,
    marker("tree", "twig"),
    next,
    { ...marker("twig", "leaf"), timestamp: at(4) },
  );
  await connect(settings, "tree", false);
  await connect(settings, "twig", true);
  assert.equal(await connected("leaf"), true);
  assert.deepEqual(await copyIn(path("leaf")), { session: "leaf", of: "twig", until: at(3) });
});

test("Copilot growing forks wait for a local event before saving the parent", async (t) => {
  const { home, path, start, append } = await garden(t, true);
  const record = new MemoryRecord(new LocalFolder(join(home, "record")), testRedactor());
  const save = () => saveCopy(record, path("leaf"), { growing: true });
  await start("twig", "tree");
  await append("leaf", {
    type: "session.start",
    timestamp: at(4),
    data: { sessionId: "leaf", context: {} },
  });
  assert.equal(await save(), false);

  await append("leaf", prompt, marker("tree", "twig"));
  assert.equal(await save(), false);
  await append(
    "leaf",
    { ...prompt, id: "pear", timestamp: at(3) },
    { ...marker("twig", "leaf"), timestamp: at(5) },
  );
  assert.equal(await save(), false);
  assert.deepEqual(await record.items(), []);

  await append("leaf", { ...prompt, id: "apple", timestamp: at(6) });
  assert.equal(await save(), true);
  const items = await record.items();
  assert.equal(items.length, 1);
  assert.partialDeepStrictEqual(items[0], {
    kind: "copy",
    session: "leaf",
    of: "twig",
    until: at(3),
  });
});

test("Copilot stops looking for markers after a newer local event", async (t) => {
  const { path, append } = await garden(t, true);
  await append("tree", { ...prompt, timestamp: at(2) }, marker("twig", "tree"));
  await append("twig", prompt);
  assert.equal(await copyIn(path("tree")), undefined);
});

test("Codex lineage stops at the last shared row even for an earlier turn", async (t) => {
  const { path, start, append } = await garden(t);
  await append("tree", answer(1, "🌱".repeat(2000)));
  await start("twig", "tree");
  await append("tree", turn(2), ask(2, "Paint the gate."));
  assert.deepEqual(await copyIn(path("twig")), { session: "twig", of: "tree", until: at(1) });
  await rm(path("tree"));
  assert.equal((await copyIn(path("twig")))?.until, at(2));
});

test("Codex answers stop at the shared byte boundary and tolerate a missing log", async (t) => {
  const { logs, path, start, append } = await garden(t);
  await start("twig", "tree");
  await append("tree", answer(2, "A later answer."));
  await append("twig", turn(3), ask(3, "How sunny?"), ask(4, "And when?"));
  const replies = async () =>
    (await messagesIn([logs]))
      .filter((m) => m.session === "twig")
      .map((m) => [m.text, m.answering]);
  assert.deepEqual(await replies(), [
    ["How sunny?", "Try the sunny plot 🌱."],
    ["And when?", undefined],
  ]);
  await rm(path("tree"));
  assert.deepEqual(await replies(), [
    ["How sunny?", undefined],
    ["And when?", undefined],
  ]);
});

test("Codex forks ignore parent replies from disabled intervals", async (t) => {
  const { logs, start, append } = await garden(t);
  await append("tree", answer(2, "A disabled reply."));
  await start("twig", "tree");
  await append("twig", turn(3), ask(3, "Where?"));
  const messages = await messagesIn([logs], {
    allows: (session, time) => session !== "tree" || time < Date.parse(at(2)),
  });
  assert.equal(messages.find((m) => m.session === "twig")?.answering, "Try the sunny plot 🌱.");
});

test("copied and referenced turns save once and keep their answers", async (t) => {
  const { home, logs, start, append } = await garden(t);
  const pilot = await garden(t, true);
  await pilot.start("twig", "tree");
  await pilot.append("twig", {
    ...prompt,
    id: "pear",
    timestamp: at(3),
    data: { ...prompt.data, content: "Plant pears." },
  });
  await start("twig", "tree", true);
  await append(
    "twig",
    turn(2, 1),
    ask(2, "Plant plums."),
    answer(2, "Try the sunny plot 🌱."),
    turn(3),
    ask(3, "Where?"),
  );
  await start("leaf", "tree");
  await append("leaf", turn(3), ask(3, "When?"));
  const record = new MemoryRecord(new LocalFolder(join(home, "record")), testRedactor());
  const save = async () => saveMessages(record, (await messagesIn([logs, pilot.logs])).values());
  assert.equal((await save()).added, 5);
  assert.equal((await save()).added, 0);
  const messages = (await record.items()).filter((m) => m.kind === "message");
  assert.deepEqual(messages.map((m) => m.text).sort(), [
    "Plant pears.",
    "Plant plums.",
    "Plant plums.",
    "When?",
    "Where?",
  ]);
  for (const text of ["When?", "Where?"])
    assert.equal(messages.find((m) => m.text === text)?.answering, "Try the sunny plot 🌱.");
});

test("a fork names its original, which is no copy of its forks, and an unsafe id is refused", async (t) => {
  const { start, path, append } = await garden(t, true);
  const original = async (id: string) => (await copyIn(path(id)))?.of;
  await start("twig", "tree");
  await append("tree", leaving("twig"));
  assert.equal(await original("twig"), "tree");
  assert.equal(await original("tree"), undefined);
  // A fork of a fork repeats the rows about both.
  await append("twig", leaving("bud"));
  await start("bud", "tree");
  await append("bud", marker("tree", "twig"), leaving("bud"), marker("twig", "bud"));
  assert.equal(await original("twig"), "tree");
  assert.equal(await original("bud"), "twig");
  await start("leaf", "../tree");
  assert.equal(await original("leaf"), undefined);
  const codex = await garden(t);
  await codex.start("twig", "../tree", true);
  assert.equal(await copyIn(codex.path("twig")), undefined);
});

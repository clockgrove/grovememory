import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, type TestContext, test } from "node:test";
import { keptBriefs } from "../src/brief.ts";
import { connect, connected, isConnected } from "../src/connect.ts";
import { holding } from "../src/holding.ts";
import { type HookInput, look } from "../src/hook.ts";
import { type Item, toMarkdown } from "../src/items.ts";
import { MemoryRecord } from "../src/record.ts";
import { Ready } from "../src/ready.ts";
import { LocalFolder } from "../src/storage.ts";
import { type NewEvent, Usage } from "../src/usage.ts";
import { does, late, readingOf, said, shown } from "./helpers/items.ts";
import { recordOf } from "./helpers/record.ts";
import { TEST_KEY, testRedactor } from "./helpers/redactor.ts";
import { strays } from "./helpers/strays.ts";

let logs: string;
let settings: string;
let next: number;
beforeEach(async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hook-"));
  [logs, settings] = [join(dir, "logs"), join(dir, "settings")];
  await mkdir(logs);
  next = 0;
  (t as TestContext).after(() => rm(dir, { recursive: true }));
  await says("shed", "Shall I paint it?");
  await says("gate", "The gate is hung.");
});

type Row = Record<string, unknown>;
/** Adds a row to a session's log, said a second after the one before it. */
const add = (session: string, row: Row) => {
  const timestamp = new Date(Date.now() + ++next * 1000).toISOString();
  const whole = { uuid: `u${next}`, timestamp, sessionId: session, isSidechain: false, ...row };
  return appendFile(join(logs, `${session}.jsonl`), `${JSON.stringify(whole)}\n`);
};
const says = (session: string, text: string) =>
  add(session, { type: "assistant", message: { content: [{ type: "text", text }] } });
const typed = (session: string, content: string, more: Row = {}) =>
  add(session, { type: "user", origin: { kind: "human" }, message: { content }, ...more });

/** What the gate's session is told, and whether that reached it. */
const told = async (more: Partial<HookInput> = {}, reached = true, withoutTerminal = false) => {
  const input = { session_id: "gate", hook_event_name: "UserPromptSubmit", ...more };
  const redactor = async () => testRedactor();
  const news = await look(input, [logs], settings, redactor, { withoutTerminal });
  if (reached) await news?.saved();
  return news?.text;
};
/** Runs the hook itself for the gate's session. Its events go to the settings' folder. */
const run = (
  input: Partial<HookInput>,
  folder: string | string[] = logs,
  env: NodeJS.ProcessEnv = {},
) =>
  spawnSync("node", [join(import.meta.dirname, "../src/hook.ts"), ...[folder].flat()], {
    input: JSON.stringify({ session_id: "gate", hook_event_name: "PostToolBatch", ...input }),
    env: {
      ...{ ...process.env, GROVEMEMORY_DIR: "", GROVEMEMORY_BRIEF_DIR: "" },
      ...{ GROVEMEMORY_CONFIG_DIR: settings, GROVEMEMORY_USAGE_DIR: settings, ...env },
    },
  });
const has = (text: string | undefined, ...words: string[]) => words.map((w) => text?.includes(w));

test("Claude project sources include home projects, multiple parents and a direct project", async () => {
  const env = { HOME: logs, CLAUDE_CONFIG_DIR: undefined };
  await connect(settings, "gate", true);
  const home = join(logs, ".claude", "projects");
  const other = join(logs, "second", "projects");
  const direct = join(logs, "single");
  const check = (folders: string[]) => {
    const { status, stdout } = run({ hook_event_name: "UserPromptSubmit" }, folders, env);
    assert.equal(status, 0);
    return JSON.parse(stdout.toString()).hookSpecificOutput.additionalContext;
  };
  for (const folder of [join(home, "one"), join(home, "two"), join(other, "three"), direct]) {
    await mkdir(folder, { recursive: true });
    logs = folder;
    await says("shed", "Ready?");
  }
  check([]);
  logs = join(home, "one");
  await typed("shed", "make the gate blue");
  logs = join(home, "two");
  await typed("barn", "leave the shed green");
  assert.deepEqual(has(check([]), "make the gate blue", "leave the shed green"), [true, true]);
  logs = join(other, "three");
  await typed("pond", "fill the pond");
  logs = direct;
  await typed("path", "pave the path");
  assert.deepEqual(has(check([home, other, direct]), "fill the pond", "pave the path"), [
    true,
    true,
  ]);
});

test("unavailable log folders leave hook news from other sessions intact", async () => {
  await told();
  await typed("shed", "paint it green");
  const empty = join(logs, "empty");
  await mkdir(empty);
  const news = await look(
    { session_id: "gate", hook_event_name: "UserPromptSubmit" },
    [empty, join(logs, "missing"), logs],
    settings,
    async () => testRedactor(),
  );
  assert.deepEqual(has(news?.text, "paint it green"), [true]);
  await news?.saved();
});

test("a session gets what was said to another one once and only once", async () => {
  await typed("shed", "paint it red");
  assert.equal(await told(), undefined); // its first look: that was before its time

  await typed("shed", "no, paint it green", { uuid: "green" });
  await typed("gate", "oil the hinges");
  assert.deepEqual(has(await told({}, false), "paint it green"), [true]);
  // That one never reached it.
  const news = await told();
  assert.deepEqual(has(news, "paint it green", "Shall I paint it?"), [true, true]);
  assert.deepEqual(has(news, "paint it red", "oil the hinges"), [false, false]);
  assert.equal(await told(), undefined);

  await says("shed", "It is green.");
  assert.equal(await told(), undefined);
  // A fork copies the rows of the session it came from.
  const before = new Date(Date.now() - 3_600_000).toISOString();
  await typed("fork", "paint it red", { timestamp: before });
  await typed("fork", "no, paint it green", { uuid: "green", forkedFrom: { sessionId: "shed" } });
  await typed("fork", "and the door blue");
  const last = await told();
  assert.deepEqual(has(last, "paint it red", "it green", "door blue"), [false, false, true]);
});

test("after a compaction it is told again what came during the context that is gone", async () => {
  await told();
  await typed("shed", "paint it green");
  await told();
  assert.deepEqual(has(await told({ source: "compact" }), "paint it green"), [true]);
  assert.equal(await told(), undefined);
  assert.equal(await told({ source: "compact" }), undefined);
});

test("a copied session goes on from what its original was told, and hears nothing said to that one", async () => {
  await told();
  await typed("shed", "paint it green", { uuid: "green" });
  await told();
  await typed("shed", "and the door blue", { uuid: "blue" });
  await typed("gate", "oil the hinges", { uuid: "oil" });
  await typed("copy", "oil the hinges", { uuid: "oil", forkedFrom: { sessionId: "gate" } });
  await typed("copy", "and the lock");
  await typed("gate", "leave the lock");

  const copy = { session_id: "copy" };
  const news = await told(copy);
  assert.deepEqual(has(news, "door blue", "leave the lock"), [true, true]);
  assert.deepEqual(has(news, "it green", "oil the hinges", "and the lock"), [false, false, false]);
  assert.equal(await told(copy), undefined);
  const again = await told({ ...copy, source: "compact" });
  assert.deepEqual(has(again, "it green", "door blue", "oil the hinges"), [true, true, false]);
});

test("a copy of another session is no news of what was said to that one", async () => {
  await told();
  await typed("shed", "paint it green", { uuid: "green" });
  await told();
  // Its context has begun anew twice since, so the green is not among what it was told.
  await told({ source: "compact" });
  await says("shed", "It is green.");
  await told({ source: "compact" });
  await typed("fork", "paint it green", { uuid: "green", forkedFrom: { sessionId: "shed" } });
  await typed("fork", "and the door blue");
  assert.deepEqual(has(await told(), "it green", "door blue"), [false, true]);
});

test("without the terminal, a prompt that came in there is not told", async () => {
  await told();
  await typed("shed", "the machine was restarted", { promptSource: "typed" });
  await typed("shed", "paint it green", { promptSource: "queued", queueSkipSlashCommands: true });
  const news = await told({}, true, true);
  assert.deepEqual(has(news, "was restarted", "paint it green"), [false, true]);
});

test("overflow omissions include messages filtered to make room after a long absence", async () => {
  await told();
  const all = Array.from({ length: 9 }, (_, at) => `plank ${at}: ${"long ".repeat(500)}`);
  for (const words of all) await typed("shed", words);
  // The record has read these two, and what they settled is over.
  const matters = (id: string) => !["claude-u10", "claude-u11"].includes(id);
  const none = async () => ({ text: "", decisions: [] });
  const input = { session_id: "gate", hook_event_name: "UserPromptSubmit" };
  const news = await look(input, [logs], settings, async () => testRedactor(), {
    openHolding: async () => ({ list: none, matters }),
  });
  await news?.saved();
  const planks = [...(news?.text ?? "").matchAll(/plank (\d)/g)].map(([, at]) => Number(at));
  assert.deepEqual([planks, news?.left], [[4, 5, 6], 4]);
  assert.deepEqual(
    news?.omitted,
    [3, 4, 5, 6, 10, 11].map((n) => ({ kind: "message", id: `claude-u${n}`, reason: "space" })),
  );
  assert.ok((news?.text.length ?? 0) <= 10_000);
  for (const expected of [[1, 2, 3], [0]]) {
    const next = await told();
    assert.deepEqual(
      Array.from(next?.matchAll(/plank (\d)/g) ?? [], (m) => Number(m[1])),
      expected,
    );
  }
  assert.equal(await told(), undefined);
});

test("an answer is told though its question was there before", async () => {
  const questions = [{ question: "Which colour?", options: [] }];
  const content = [{ type: "tool_use", id: "ask", name: "AskUserQuestion", input: { questions } }];
  await add("shed", { type: "assistant", message: { content } });
  await told();
  // Longer than what is read before the new part at first.
  await add("shed", { type: "progress", data: "x".repeat(100_000) });
  await told();
  await add("shed", {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "ask" }] },
    toolUseResult: { questions, answers: { "Which colour?": "the dark green" } },
  });
  assert.deepEqual(has(await told(), "the dark green", "Which colour?"), [true, true]);
});

test("private values do not come along, and a subagent takes nothing from its session", async () => {
  await told();
  await typed("shed", "write to elm@example.com");
  assert.equal(await told({ agent_id: "a1" }), undefined);
  assert.deepEqual(has(await told(), "write to", "elm@example.com"), [true, false]);
});

test("what it told is written down by its ids, and that it looked once for a prompt", async () => {
  await connect(settings, "gate", true);
  run({ hook_event_name: "SessionStart", source: "startup" });
  await typed("shed", "paint it green", { uuid: "green" });
  const { stdout } = run({});
  const { additionalContext } = JSON.parse(stdout.toString()).hookSpecificOutput;
  const { events } = await new Usage(new LocalFolder(settings), "hook").events();
  assert.partialDeepStrictEqual(events, [
    { kind: "health", source: "hook", session: "gate" },
    { kind: "told", session: "gate", on: "PostToolBatch", messages: ["claude-green"], left: 0 },
  ]);
  assert.equal(events.length, 2);
  assert.partialDeepStrictEqual(events[1], { characters: additionalContext.length });

  await typed("shed", "and the door blue");
  const { status, stdout: told } = run({ hook_event_name: "UserPromptSubmit" }, logs, {
    GROVEMEMORY_USAGE_DIR: "not/a/full/path",
  });
  assert.deepEqual([status, told.includes("and the door blue")], [0, true]);
});

test("while the memory is off it says nothing, and after that what came in the meantime", async () => {
  await told();
  await typed("shed", "paint it green");
  await writeFile(join(settings, "off"), "");
  assert.equal(await told(), undefined);
  await connect(settings, "gate", true);
  const { stdout } = run({}, "/none");
  assert.equal(stdout.toString(), "");
  await rm(join(settings, "off"));
  assert.deepEqual(has(await told(), "paint it green"), [true]);
});

test("when it cannot look it says nothing, and writes down that it failed", async () => {
  await connect(settings, "gate", true);
  const { status, stdout } = run({}, join(logs, "none"));
  const { events } = await new Usage(new LocalFolder(settings), "hook").events();
  assert.deepEqual([status, stdout.toString()], [0, ""]);
  assert.deepEqual(
    events.map((event) => event.kind === "failure" && [event.session, event.why]),
    [["gate", "Error"]],
  );
});

test("a session that is not connected is told nothing, and nothing is looked for", async () => {
  // It would fail at this folder of logs, and write that down.
  const quiet = run({ transcript_path: join(logs, "gate.jsonl") }, join(logs, "none"));
  assert.deepEqual([quiet.status, quiet.stdout.toString()], [0, ""]);
  await assert.rejects(readdir(settings), { code: "ENOENT" });
});

test("a copy counts as its original does, until it is said for the copy itself", async () => {
  const is = (session: string) => {
    const transcript_path = join(logs, `${session}.jsonl`);
    return isConnected(settings, { session_id: session, transcript_path });
  };
  const copied = (session: string, of: string) =>
    typed(session, "oil it", { uuid: "oil", forkedFrom: { sessionId: of } });
  assert.equal(await is("copy"), false); // it has no log yet
  await copied("copy", "gate");
  await copied("twice", "copy");
  assert.equal(await is("twice"), false);
  await connect(settings, "gate", true);
  assert.deepEqual(await Promise.all(["gate", "copy", "twice", "shed"].map((s) => is(s))), [
    ...[true, true, true, false],
  ]);
  await connect(settings, "copy", false);
  assert.deepEqual([await is("gate"), await is("twice")], [true, false]);
  await connect(settings, "copy", true);
  await connect(settings, "gate", false);
  assert.deepEqual(await connected(settings), [
    { session: "copy", copyOf: "gate" },
    { session: "twice", copyOf: "copy" },
  ]);
});

test("the command connects the session it is run in, and lists it", async () => {
  const command = (...given: string[]) =>
    spawnSync("node", [join(import.meta.dirname, "../src/connect.ts"), ...given], {
      env: { ...process.env, GROVEMEMORY_CONFIG_DIR: settings, CLAUDE_CODE_SESSION_ID: "gate" },
    });
  assert.equal(command("on").status, 0);
  assert.match(command().stdout.toString(), /^gate on$/m);
  assert.deepEqual([command("on", "the gate").status, command("of").status], [1, 1]);
  command("off");
  assert.match(command().stdout.toString(), /^gate off$/m);
});

test("at its start and after a compaction it gets what holds for its projects, and not in between", async () => {
  const items = [
    ...said("green", 1, { applies: ["shed"] }),
    ...said("oak", 2, { applies: ["fence"] }),
    ...said("quiet", 3, { applies: "everywhere" }),
  ];
  const record = join(settings, "../record");
  await strays(new LocalFolder(record));
  for (const item of items) {
    const path = join(record, "items", item.receivedAt.slice(0, 10), `${item.id}.md`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, toMarkdown(item));
  }
  const cwd = join(settings, "../repository");
  spawnSync("git", ["init", "-q", cwd]);
  spawnSync("git", ["-C", cwd, "remote", "add", "origin", "https://github.com/elm/shed.git"]);
  await connect(settings, "gate", true);

  const given = async (hook_event_name: string, source?: string) => {
    const input = { hook_event_name, cwd, ...(source && { source }) };
    const { stdout } = run(input, logs, { GROVEMEMORY_DIR: record });
    return stdout.toString();
  };
  for (const source of ["startup", "compact"])
    assert.deepEqual(has(await given("SessionStart", source), "[green]", "[quiet]", "[oak]"), [
      ...[true, true, false],
    ]);
  assert.equal(await given("UserPromptSubmit"), "");
  const { events } = await new Usage(new LocalFolder(settings), "hook").events();
  const tellings = events.filter((event) => event.kind === "told");
  assert.deepEqual(
    tellings.map(({ decisions }) => decisions?.toSorted()),
    [
      ["green", "quiet"],
      ["green", "quiet"],
    ],
  );

  // A record that can't be read takes nothing from what is new.
  await writeFile(join(record, "items/2031-06-01/green.md"), "broken");
  await rm(join(record, "holding.db"));
  await typed("shed", "paint it blue");
  assert.deepEqual(has(await given("SessionStart", "resume"), "it blue", "[quiet]"), [true, false]);
});

test("the list has what fits, and a message counts while something from it does", async () => {
  const briefs = keptBriefs({});
  const reading = (id: string): Item => ({
    ...{ ...late, id: `r-${id}`, kind: "reading", message: `m-${id}`, by: "a", decisions: [] },
  });
  const items = [
    ...said("green", 1),
    ...said("blue", 2, does("replaces", "green")),
    ...said("once", 3, { lasts: "once" }),
    ...said("stop", 4, { lasts: "once", ...does("ends", "blue") }),
    ...said("unread", 5, { lasts: "once" }),
    ...said("oak", 6, { applies: ["shed"] }),
    ...said("elm", 7, { applies: ["shed"] }, { renamed: [{ was: "hut", now: "shed" }] }),
    ...said("vague", 8),
    ...["green", "blue", "once", "stop", "oak"].map(reading),
  ];
  const folder = join(settings, "../record");
  await mkdir(folder);
  const ready = new Ready(folder);
  await ready.make(await recordOf(...items));
  const { list, matters } = holding(ready, briefs);
  assert.deepEqual(
    ["green", "blue", "once", "stop", "unread", "oak"].map((id) => matters(`m-${id}`)),
    [false, true, false, true, true, true],
  );
  assert.deepEqual((await list(["hut"], 5000)).decisions, ["elm", "oak", "vague"]);
  const { text } = await list(["hut"], 5000);
  const short = await list(["hut"], text.length + 60);
  assert.deepEqual(short.decisions, ["elm", "oak"]);
  assert.ok(short.text.length <= text.length + 60);
});

test("what was erased is not told from the log", async () => {
  await told();
  await typed("shed", "paint it green", { uuid: "green" });
  await typed("shed", "oil the hinges");
  const erased = async () => ["claude-green"];
  const input = { session_id: "gate", hook_event_name: "UserPromptSubmit" };
  const news = await look(input, [logs], settings, async () => testRedactor(), { erased });
  assert.deepEqual(has(news?.text, "oil the hinges", "paint it green"), [true, false]);
});

test("a session's id that a log gives is no way out of the settings' folder", async () => {
  await mkdir(join(settings, "sessions"), { recursive: true });
  await writeFile(join(settings, "on"), "on");
  await writeFile(
    join(settings, "last.json"),
    JSON.stringify({ began: "2001", told: [], context: {}, done: {} }),
  );
  await typed("copy", "oil it", { uuid: "oil", forkedFrom: { sessionId: "../on" } });
  const transcript_path = join(logs, "copy.jsonl");
  assert.equal(await isConnected(settings, { session_id: "copy", transcript_path }), false);
  // Its first look only marks where the logs are, as that of a session that is no copy does.
  await typed("far", "oil it", { uuid: "far", forkedFrom: { sessionId: "../last" } });
  await typed("shed", "paint it green");
  assert.equal(await told({ session_id: "far" }), undefined);
});

test("global off defers session instructions until the first active prompt", async () => {
  await connect(settings, "gate", true);
  await writeFile(join(settings, "off"), "");
  const prompt = () => run({ hook_event_name: "UserPromptSubmit" }).stdout.toString();
  assert.equal(prompt(), "");
  await rm(join(settings, "off"));
  assert.match(prompt(), /search_memory/);
  assert.equal(prompt(), "");
});

test("a switched-off prompt cannot end a hook outage", async () => {
  await connect(settings, "gate", true);
  const prompt = { hook_event_name: "UserPromptSubmit" } as const;
  run(prompt, join(logs, "none"));
  await writeFile(join(settings, "off"), "");
  run(prompt);
  await rm(join(settings, "off"));
  run(prompt);
  const { events } = await new Usage(new LocalFolder(settings), "hook").events();
  assert.deepEqual(
    events.flatMap((event) =>
      event.kind === "failure" ? [event.where] : event.kind === "health" ? [event.completed] : [],
    ),
    ["hook", undefined, "hook"],
  );
});

test("hook quotes every line of titles, messages and replies", async () => {
  await told();
  const breaks = "one\ntwo\rthree\u2028four\u2029five\r\nsix\vseven\feight\u0085nine";
  await add("shed", { type: "custom-title", customTitle: breaks + "x".repeat(500) + "end" });
  await says("shed", "reply " + breaks);
  await typed("shed", "message " + breaks);
  const lines = (await told())?.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/) ?? [];
  const title = "one two three four five six seven eight nine";
  const quoted = (first: string) =>
    [first + " one", ...title.split(" ").slice(1)].map((word) => "> " + word);
  assert.deepEqual(lines.slice(lines.indexOf("Session title:") + 1, -2), [
    "> " + title + "x".repeat(119 - title.length) + "…",
    "They sent:",
    ...quoted("message"),
    "They were answering this:",
    ...quoted("reply"),
  ]);
});

test("no field that the hook prints has a word from the owner's list", async () => {
  const root = dirname(logs);
  const [cwd, folder] = [join(root, "copperline-app"), join(root, "record")];
  spawnSync("git", ["init", "-q", cwd]);
  await connect(settings, "gate", true);
  await writeFile(join(settings, "remove.txt"), "Copperline\n");
  await writeFile(join(settings, "key"), TEST_KEY.toString("hex"), { mode: 0o600 });
  const env = { GROVEMEMORY_DIR: folder };
  const record = new MemoryRecord(
    new LocalFolder(folder),
    testRedactor({ remove: ["Copperline"] }),
  );
  for (const { receivedAt: _, ...item } of said("lamp", 1, { applies: "everywhere" }))
    await record.add(item);
  await add("gate", {
    type: "user",
    origin: { kind: "human" },
    message: { content: "hang the copperline gate" },
    cwd,
  });
  const start = run({ hook_event_name: "SessionStart", source: "startup", cwd }, logs, env);

  await add("shed", { type: "custom-title", customTitle: "Copperline launch" });
  await add("shed", {
    type: "assistant",
    message: {
      content: [
        { type: "text", text: "Shall I rename Copperline?" },
        ...["robin/copperline", "robin/my_copperline.site", "robin/shed"].map((repo, n) => ({
          ...{ type: "tool_use", id: `t${n}`, name: "Bash" },
          input: { command: `gh pr list --repo ${repo}` },
        })),
      ],
    },
  });
  await typed("shed", "Rename COPPERLINE.", { cwd });
  const news = run({ hook_event_name: "UserPromptSubmit", cwd }, logs, env);

  const printed = [start, news].map(({ stdout }) => {
    const { additionalContext } = JSON.parse(stdout.toString()).hookSpecificOutput;
    return String(additionalContext).replaceAll(root, "");
  });
  for (const text of printed) assert.doesNotMatch(text, /copperline/i);
  const [holds = "", tells = ""] = printed;
  const name = "-[0-9a-f]{10}-";
  assert.match(holds, new RegExp(`that holds now, for ${name} and everywhere`));
  assert.match(tells, new RegExp(`said to another session on ${name}, ${name}, ${name}, shed:`));
  assert.match(tells, /Session title:\n> \[private:[0-9a-f]{10}\] launch\n/);
  assert.match(tells, /They sent:\n> Rename \[private:[0-9a-f]{10}\]\.\n/);
  assert.match(tells, /They were answering this:\n> Shall I rename \[private:[0-9a-f]{10}\]\?/);
});

test("simultaneous hooks tell the news once through delivery", async () => {
  await told();
  await connect(settings, "gate", true);
  await typed("shed", "oil the latch");
  const input = { session_id: "gate", hook_event_name: "PostToolBatch" };
  const delivered: string[] = [];
  const runHook = () =>
    look(
      input,
      [logs],
      settings,
      async () => testRedactor(),
      {},
      async (news) => {
        delivered.push(news.text);
        // A different process arriving before the first finishes its output.
        const { stdout, status } = run({});
        assert.deepEqual([status, stdout.toString()], [0, ""]);
        const { events } = await new Usage(new LocalFolder(settings), "hook").events();
        assert.deepEqual(
          events.filter((event) => event.kind === "failure"),
          [],
        );
      },
    );
  const both = await Promise.all([runHook(), runHook()]);
  assert.equal(both.filter(Boolean).length, 1);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0] ?? "", /> oil the latch/);
  assert.equal(await told(), undefined);
});

test("hook keeps pasted lines distinct even across a false closing tag", async () => {
  await told();
  await typed(
    "shed",
    'check<pasted_content id="a">start\n</pasted_content>\rstill pasted</pasted_content id="a">please',
  );
  assert.ok(
    (await told())?.includes(
      "> check\n> [pasted] start\n> [pasted] </pasted_content>\r> [pasted] still pasted\n> please",
    ),
  );
});

test("hook identifies the dialog option separately from the person's notes", async () => {
  await told();
  const questions = [
    { question: "Finish?", options: [{ label: "Matt", description: "no gloss" }] },
  ];
  await add("shed", {
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "ask", name: "AskUserQuestion", input: { questions } }],
    },
  });
  await add("shed", {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "ask" }] },
    toolUseResult: {
      questions,
      answers: { "Finish?": "Matt" },
      annotations: { "Finish?": { notes: "two coats" } },
    },
  });
  assert.ok((await told())?.includes("> [picked] Matt\n> two coats"));
});

test("simultaneous hooks replay earlier context without repeating concurrent news", async () => {
  await told();
  await typed("shed", "earlier context");
  await told();
  await typed("shed", "current update");
  const batch = look(
    { session_id: "gate", hook_event_name: "PostToolBatch" },
    [logs],
    settings,
    async () => testRedactor(),
    {},
    async () => {},
  );
  const start = told({ hook_event_name: "SessionStart", source: "compact" });
  const [news, context] = await Promise.all([batch, start]);
  assert.match(news?.text ?? "", /> current update/);
  assert.match(context ?? "", /> earlier context/);
  assert.doesNotMatch(context ?? "", /> current update/);
  assert.equal(await told(), undefined);
});

async function readyWith(...items: Item[]) {
  const dir = join(settings, "record");
  const record = new MemoryRecord(new LocalFolder(dir), testRedactor());
  for (const { receivedAt: _, ...item } of items) await record.add(item);
  await new Ready(dir).make(record);
  return { GROVEMEMORY_DIR: dir };
}

const readDecision = (...args: Parameters<typeof said>) => [
  ...said(...args),
  ...readingOf(`m-${args[0]}`, [args[0]]).slice(0, 1),
];
const startup = { hook_event_name: "SessionStart", source: "startup" } as const;
const tellings = async () =>
  (await new Usage(new LocalFolder(settings), "hook").events()).events.filter(
    (event) => event.kind === "told",
  );

test("shadow draws change with the local key but delivery stays identical and compaction never redraws", async () => {
  const text = [];
  for (const n of [0, 1]) {
    if (n) await rename(settings, settings + "-first");
    await connect(settings, "gate", true);
    const env = await readyWith(...readDecision("green", 1));
    const folder = join(settings, "comparison");
    await mkdir(folder, { recursive: true });
    const db = new DatabaseSync(join(folder, "local.db"));
    db.exec("CREATE TABLE secret(id INTEGER PRIMARY KEY,key BLOB)");
    db.prepare("INSERT INTO secret VALUES (1,?)").run(Buffer.alloc(32, n));
    db.close();
    text.push(run(startup, logs, env).stdout.toString());
    run({ ...startup, source: "compact" }, logs, env);
    const events = await tellings();
    assert.deepEqual(
      events.map((e) => e.decisions),
      [["green"], ["green"]],
    );
    assert.deepEqual(
      events.map((e) => e.draws),
      [
        [{ decision: "green", eligible: true, chance: 0.5, holdBack: n === 1, cost: "unjudged" }],
        [],
      ],
    );
  }
  assert.equal(text[0], text[1]);
  assert.match(text[0] ?? "", /green/);
});

test("draw exclusions protect restrictions, deadlines, owner edits, changes, local, uncertain and requested decisions", async () => {
  await connect(settings, "gate", true);
  run(startup, logs, await readyWith(...readDecision("old", 1)));
  const usage = new Usage(new LocalFolder(settings), "server");
  await usage.add({
    kind: "served",
    session: "gate",
    tool: "what_holds",
    decisions: ["tool"],
    others: [],
    characters: 10,
    ms: 1,
  });
  const env = await readyWith(
    ...readDecision("stop", 1, { holdsBack: true, lasts: "until", until: "dry" }),
    ...readDecision("wait", 1, { lasts: "until", until: "dry" }),
    ...readDecision("due", 1, { lasts: "until", until: "dry" }),
    shown("due", "new", "happened", "due"),
    { ...late, kind: "addition", id: "added", applies: "everywhere", text: "Use oak." },
    ...readDecision("edited", 1),
    { ...late, kind: "wording", id: "wording", of: "edited", text: "Use green." },
    ...readDecision("new", 2, does("replaces", "old", "yes")),
    ...readDecision("local", 1, {}, { session: "gate" }),
    ...said("unread", 1),
    ...readDecision("unclear", 1, { missing: "Which gate?" }),
    ...readDecision("tool", 1),
  );
  run({ ...startup, source: "compact" }, logs, env);
  const events = await tellings();
  const draws = events[1]?.draws ?? [];
  assert.deepEqual(Object.fromEntries(draws.map((d) => [d.decision, d.reason])), {
    stop: "holdsBack",
    wait: "until",
    due: "due",
    added: "owner",
    edited: "owner",
    new: "changes",
    local: "own",
    unread: "unread",
    unclear: "unclear",
    tool: "tool",
  });
  for (const draw of draws)
    assert.deepEqual([draw.eligible, draw.chance, draw.holdBack], [false, 0, false]);
});

test("batch time accumulates by session until its next prompt without extra events", async () => {
  for (const session_id of ["gate", "shed"]) {
    await connect(settings, session_id, true);
    run({ ...startup, session_id });
  }
  const usage = new Usage(new LocalFolder(settings), "hook");
  for (const session_id of ["gate", "shed", "gate"]) run({ session_id });
  assert.equal((await usage.events()).events.length, 2);
  const db = new DatabaseSync(join(settings, "comparison", "local.db"), { readOnly: true });
  const totals = db
    .prepare("SELECT ms FROM batch ORDER BY session")
    .all()
    .map((row) => Number(row.ms));
  db.close();
  assert.equal(totals.length, 2);
  assert.ok(totals.every((n) => n > 0));
  const { batches } = await import("../src/comparison.ts");
  batches(settings, "gate", 17);
  batches(settings, "gate", 23);
  for (const session_id of ["gate", "shed", "gate"])
    run({ hook_event_name: "UserPromptSubmit", session_id });
  const events = (await usage.events()).events.filter((e) => e.kind === "health");
  assert.deepEqual(
    events.slice(2).map((e) => e.batchMs),
    [Number(totals[0]) + 40, totals[1], 0],
  );
});

test("omissions in a told event name only messages that did not fit", async () => {
  await connect(settings, "gate", true);
  run(startup);
  for (let i = 0; i < 9; i++) await typed("shed", "long ".repeat(500), { uuid: `long-${i}` });
  run({});
  const [event] = await tellings();
  assert.ok(event && event.left > 0);
  assert.deepEqual(
    event.omitted,
    Array.from({ length: event.left }, (_, i) => ({
      kind: "message",
      id: `claude-long-${i}`,
      reason: "space",
    })),
  );
});

for (const [how, target, ...answers] of [
  ["replaces", "old", "yes"],
  ["replaces", "mid", "yes"],
  ["ends", "old", "yes"],
  ["replaces", "old", "no", "unclear"],
] as const) {
  test(`draw exclusions follow the effective target when new ${how} ${target} (${answers.join(", ")})`, async () => {
    await connect(settings, "gate", true);
    const old = readDecision("old", 1);
    const mid = readDecision("mid", 2, does("replaces", "old", "yes"));
    run(startup, logs, await readyWith(...old, ...(target === "old" ? mid : [])));
    const env = await readyWith(
      ...(target === "mid" ? mid : []),
      ...readDecision("new", 3, does(how, target, ...answers)),
    );
    run({ ...startup, source: "resume" }, logs, env);
    const [first, next] = await tellings();
    assert.deepEqual(first?.decisions, [target === "old" ? "mid" : "old"]);
    assert.deepEqual(next?.decisions, ["new"]);
    assert.deepEqual(next?.draws, [
      {
        decision: "new",
        eligible: false,
        reason: "changes",
        chance: 0,
        holdBack: false,
        cost: "unjudged",
      },
    ]);
  });
}

test("draw exclusions recognize a local restatement", async () => {
  await connect(settings, "gate", true);
  run(
    startup,
    logs,
    await readyWith(
      ...readDecision("oak", 1),
      ...readDecision("again", 2, does("again", "oak", "yes"), { session: "gate" }),
    ),
  );
  assert.partialDeepStrictEqual((await tellings())[0]?.draws?.[0], {
    decision: "oak",
    eligible: false,
    reason: "own",
    chance: 0,
  });
});

test("draw exclusions remember news across compactions", async () => {
  await connect(settings, "gate", true);
  run(startup);
  await typed("shed", "Use oak.", { uuid: "oak" });
  run({});
  for (let i = 0; i < 2; i++) run({ ...startup, source: "compact" });
  const old = readDecision("old", 1).map((item): Item => {
    if (item.kind === "message") return { ...item, id: "claude-oak" };
    if (item.kind === "decision" || item.kind === "reading")
      return { ...item, message: "claude-oak" };
    return item;
  });
  run(
    { ...startup, source: "resume" },
    logs,
    await readyWith(...old, ...readDecision("new", 2, does("replaces", "old", "yes"))),
  );
  const events = await tellings();
  assert.deepEqual(events[0]?.messages, ["claude-oak"]);
  assert.partialDeepStrictEqual(events.at(-1)?.draws?.[0], {
    decision: "new",
    eligible: false,
    reason: "changes",
    chance: 0,
  });
});

test("active draw hides the decision across compaction and releases it on the first settled moment", async () => {
  await connect(settings, "gate", true);
  run(startup);
  await typed("shed", "Use green.", { uuid: "green" });
  const green = readDecision("green", 1, { lowStakes: true }).map((item): Item => {
    if (item.kind === "message") return { ...item, id: "claude-green" };
    if (item.kind === "decision" || item.kind === "reading")
      return { ...item, message: "claude-green" };
    return item;
  });
  const env = await readyWith(...green, ...readDecision("other", 1));
  const began = await enableComparison();
  const first = run(startup, logs, env).stdout.toString();
  assert.doesNotMatch(first, /green/);
  assert.match(first, /other/);
  assert.deepEqual(
    (await tellings())[0]?.draws?.find((d) => d.decision === "green"),
    { decision: "green", eligible: true, chance: 0.5, holdBack: true, cost: "low", run: began },
  );
  assert.doesNotMatch(run({ ...startup, source: "compact" }, logs, env).stdout.toString(), /green/);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { createServer } = await import("../src/mcp.ts");
  const [near, far] = InMemoryTransport.createLinkedPair();
  const record = new MemoryRecord(new LocalFolder(env.GROVEMEMORY_DIR), testRedactor());
  await createServer({ record, session: "gate" }).connect(far);
  const client = new Client({ name: "sample", version: "1" });
  await client.connect(near);
  const answer = await client.callTool({ name: "what_holds", arguments: {} });
  assert.match(JSON.stringify(answer.content), /green/);
  await client.close();
  const usage = new Usage(new LocalFolder(settings), "feeder");
  for (const role of ["one", "other"] as const)
    await usage.add({
      kind: "assessment",
      wording: "s3",
      session: "gate",
      extract: "stretch",
      subject: "green",
      role,
      model: "maker/" + role,
      answer: "by",
      validity: "holds",
    });
  assert.match(run({}, logs, env).stdout.toString(), /green/);
  assert.doesNotMatch(run({}, logs, env).stdout.toString(), /green/);
});

test("an owner edit releases the current wording before any judgment", async () => {
  await connect(settings, "gate", true);
  const green = readDecision("green", 1, { lowStakes: true });
  const env = await readyWith(...green);
  await enableComparison();
  assert.doesNotMatch(run(startup, logs, env).stdout.toString(), /green/);
  assert.equal((await tellings())[0]?.draws?.[0]?.holdBack, true);
  await readyWith({
    ...late,
    id: "new-wording",
    kind: "wording",
    of: "green",
    text: "Choose jade.",
  });
  assert.match(run({}, logs, env).stdout.toString(), /Choose jade/);
});

async function enableComparison() {
  const folder = join(settings, "comparison");
  await mkdir(folder, { recursive: true });
  const db = new DatabaseSync(join(folder, "local.db"));
  db.exec("CREATE TABLE secret(id INTEGER PRIMARY KEY,key BLOB)");
  db.prepare("INSERT INTO secret VALUES (1,?)").run(Buffer.alloc(32, 1));
  db.close();
  const began = "2020-01-01T00:00:00.000Z";
  await writeFile(join(folder, "on"), began);
  return began;
}

test("a decision selected for the prompt stays hidden on recall", async () => {
  await connect(settings, "gate", true);
  await told();
  const env = await readyWith(
    ...readDecision("green", 1, { lowStakes: true }),
    ...readDecision("blue", 2, { text: "blue ".repeat(400) }),
  );
  await enableComparison();
  const current = holding(new Ready(env.GROVEMEMORY_DIR), keptBriefs({}));
  let matched = false;
  const did: NewEvent[] = [];
  const news = await look(
    { session_id: "gate", hook_event_name: "UserPromptSubmit", prompt: "What colour?" },
    [logs],
    settings,
    async () => testRedactor(),
    {
      did,
      compare: async () => new Usage(new LocalFolder(settings), "hook"),
      openHolding: async () => ({
        ...current,
        list: (projects, _, versions) => current.list(projects, 900, versions),
      }),
      judge: async (_, lines) =>
        lines.map((line) => {
          if (line.includes("green")) matched = true;
          return line.includes("green");
        }),
    },
  );
  assert.ok(matched);
  assert.equal(news?.draws?.[0]?.holdBack, true);
  assert.deepEqual(news?.omitted, [{ kind: "decision", id: "blue", reason: "relevance" }]);
  assert.ok(!did.some((event) => event.kind === "told"));
  assert.doesNotMatch(news?.text ?? "", /green/);
});

test("an invalid comparison timestamp logs a hook failure", async () => {
  await connect(settings, "gate", true);
  const env = await readyWith(...readDecision("green", 1, { lowStakes: true }));
  await enableComparison();
  await writeFile(join(settings, "comparison/on"), "2020-01-01T00:00:00Z");
  assert.match(run(startup, logs, env).stdout.toString(), /green/);
  const { events } = await new Usage(new LocalFolder(settings), "hook").events();
  assert.ok(events.some((e) => e.kind === "failure" && e.where === "hook"));
});

test("a held decision survives session and comparison lock timeouts", async () => {
  await connect(settings, "gate", true);
  const env = await readyWith(
    ...readDecision("green", 1, { lowStakes: true }),
    ...readDecision("blue", 1),
  );
  await enableComparison();
  await mkdir(join(settings, "looks"), { recursive: true });
  const lock = new DatabaseSync(join(settings, "looks/gate.lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
    assert.doesNotMatch(run(startup, logs, env).stdout.toString(), /green/);
  } finally {
    lock.close();
  }
  assert.equal((await tellings())[0]?.draws?.find((d) => d.decision === "green")?.holdBack, true);
  const compact = { ...startup, source: "compact" };
  assert.doesNotMatch(run(compact, logs, env).stdout.toString(), /green/);
  const db = new DatabaseSync(join(settings, "comparison/local.db"));
  try {
    db.exec("BEGIN EXCLUSIVE");
    const text = run(compact, logs, env).stdout.toString();
    assert.match(text, /blue/);
    assert.doesNotMatch(text, /green/);
  } finally {
    db.close();
  }
});

test("a reread releases the replacement once when holding back ends", async () => {
  await connect(settings, "gate", true);
  const message = "m-green0";
  const original = readingOf(message, ["Use green."]);
  const env = await readyWith(
    said("green0", 1)[0]!,
    ...original.map(
      (item): Item => (item.kind === "decision" ? { ...item, lowStakes: true } : item),
    ),
  );
  await enableComparison();
  assert.doesNotMatch(run(startup, logs, env).stdout.toString(), /Use green/);
  assert.equal((await tellings())[0]?.draws?.[0]?.holdBack, true);
  await readyWith(
    ...readingOf(message, ["Use jade."]).map((item): Item => {
      if (item.kind === "reading") return { ...item, id: "again", replaces: [message + "-r"] };
      if (item.kind === "decision")
        return { ...item, id: "again-d1", was: [message + "-d1"], lowStakes: true };
      return item;
    }),
  );
  await rm(join(settings, "comparison/on"));
  assert.match(run({}, logs, env).stdout.toString(), /Use jade/);
  assert.equal((await tellings()).at(-1)?.comparisonOff, true);
  assert.doesNotMatch(run({}, logs, env).stdout.toString(), /Use jade/);
});

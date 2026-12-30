import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { toText } from "../src/answer-text.ts";
import { finder } from "../src/answers.ts";
import { SetupError } from "../src/failure.ts";
import { isNoSuchRepository } from "../src/github.ts";
import {
  messagesFrom,
  messagesIn,
  type LogOptions,
  type NewMessage,
  pastes,
  readLogs,
} from "../src/logs.ts";
import { saveCopy } from "../src/save-logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { countLogs, saveLogs } from "./helpers/logs.ts";
import { testRedactor } from "./helpers/redactor.ts";

let dir: string;
let next: number;
beforeEach(async (t) => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "logs-")));
  next = 0;
  (t as import("node:test").TestContext).after(() => rm(dir, { recursive: true }));
});

type Row = Record<string, unknown>;
const at = (minute: number) => `2031-04-01T09:${String(minute).padStart(2, "0")}:00.000Z`;
/** One row of an invented log, a minute after the one before it. */
const row = (type: string, more: Row): Row => ({
  type,
  uuid: `u${++next}`,
  timestamp: at(next),
  sessionId: "shed",
  isSidechain: false,
  ...more,
});
const human = { origin: { kind: "human" } };
const user = (content: unknown, more: Row = {}) =>
  row("user", { message: { role: "user", content }, ...more });
const typed = (content: unknown, more: Row = {}) =>
  user(content, { ...human, promptSource: "queued", queueSkipSlashCommands: true, ...more });
const midTurn = (prompt: unknown, more: Row = {}) => {
  const attachment = { type: "queued_command", commandMode: "prompt", prompt, ...human, ...more };
  return row("attachment", { attachment });
};
const says = (text: string, more: Row = {}) =>
  row("assistant", { message: { model: "elm-2", content: [{ type: "text", text }] }, ...more });
const command = (name: string, args: string) =>
  `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>`;
const result = (id: string, toolUseResult: unknown) =>
  user([{ type: "tool_result", tool_use_id: id, content: "-" }], { toolUseResult });
const asks = (id: string, name = "AskUserQuestion") =>
  row("assistant", { message: { model: "oak-1", content: [{ type: "tool_use", id, name }] } });

const log = async (name: string, ...rows: (Row | string)[]) => {
  await mkdir(dirname(join(dir, name)), { recursive: true });
  const text = rows.map((each) => (typeof each === "string" ? each : JSON.stringify(each)));
  await writeFile(join(dir, name), `${text.join("\n")}\n`);
};
const same = async (message: NewMessage) => message;
const read = async (options?: LogOptions) => {
  const found: NewMessage[] = [];
  for await (const message of readLogs([dir], same, options)) found.push(message);
  return found;
};
const texts = async (options?: LogOptions) => (await read(options)).map(({ text }) => text);

test("only rows the log marks as the person's are taken", async () => {
  await log(
    "a.jsonl",
    typed("paint the shed"),
    user("job done", { origin: { kind: "task-notification" } }),
    user("the other session says hi", { origin: { kind: "peer" }, isMeta: true }),
    user("carry on", { origin: { kind: "auto-continuation" } }),
    user("hook says no", { isMeta: true }),
    typed("the body of a skill", { isMeta: true }),
    typed("the talk so far", { isCompactSummary: true }),
    typed("do your part", { isSidechain: true }),
    user("[Request interrupted by user]", { interruptedMessageId: "x" }),
    user("a program's prompt", { promptSource: "sdk" }),
    user(command("audit", "a program's words"), { promptSource: "sdk" }),
    typed("Try again", { textNotTyped: true }),
    midTurn("job done", { origin: { kind: "task-notification" } }),
    midTurn("the other session says hi", { origin: { kind: "peer" }, isMeta: true }),
    midTurn("Try again", { textNotTyped: true }),
    row("queue-operation", { operation: "enqueue", content: "paint the shed" }),
    row("last-prompt", { lastPrompt: "paint the shed" }),
    typed("<system-reminder>\nIt is late.\n</system-reminder>"),
    typed([
      { type: "text", text: "<system-reminder>\nIt is late.\n</system-reminder>" },
      { type: "text", text: "and the door" },
    ]),
  );
  assert.deepEqual(await texts(), ["paint the shed", "and the door"]);
});

test("words given in other ways are the person's too", async () => {
  await log(
    "a.jsonl",
    midTurn("make it green"),
    midTurn([{ type: "text", text: "dark green" }]),
    user(command("audit", "the shed only")),
    row("system", { subtype: "local_command", content: command("rename", "Shed") }),
    user(command("compact", "")),
    row("system", { subtype: "local_command", content: "<local-command-stdout>ok" }),
    user("<bash-input>ls shed</bash-input>"),
    user("<bash-stdout>door</bash-stdout>"),
  );
  const expected = ["make it green", "dark green", "/audit the shed only", "/rename Shed"];
  assert.deepEqual(await texts(), [...expected, "! ls shed"]);
  assert.deepEqual((await countLogs([dir])).months, {
    "2031-04": { "mid-turn": 2, command: 2, shell: 1 },
  });
});

test("each answer in a dialog is a message that answers its question", async () => {
  const option = (label: string) => ({ label, description: `${label} paint` });
  const question = (text: string) => ({
    question: text,
    options: [option("Green"), option("Red")],
  });
  const questions = [question("Door?"), question("Roof?"), question("Walls?")];
  const answers = { "Door?": "Green", "Walls?": "neither, leave the wood" };
  const annotations = { "Door?": { notes: "a dark one" }, "Roof?": { unanswered: "skipped" } };
  await log(
    "a.jsonl",
    asks("t1"),
    result("t1", { questions, answers, annotations }),
    asks("t2"),
    result("t2", "Error: the person dismissed it"),
    asks("t3", "Survey"),
    result("t3", { questions, answers }),
  );
  const found = await read();
  assert.deepEqual(
    found.map(({ id, text }) => [id, text]),
    [
      ["claude-u2-1", "[picked] Green\na dark one"],
      ["claude-u2-3", "neither, leave the wood"],
    ],
  );
  assert.equal(found[0]?.model, "oak-1");
  assert.equal(found[0]?.answering, "Door?\n- Green: Green paint\n- Red: Red paint");
});

test("a message answers what had been said when it was sent, not when it was read", async () => {
  await log(
    "a.jsonl",
    typed("hello"),
    says(`${"long ago ".repeat(400)}Shall I paint it?`),
    says("a helper's words", { isSidechain: true }),
    row("assistant", {
      message: {
        model: "<synthetic>",
        content: [{ type: "text", text: "No response requested." }],
      },
    }),
    says("Now sweeping."),
    typed("yes", { sentAtMs: Date.parse(at(4)) }),
    row("assistant", {
      isApiErrorMessage: true,
      message: { model: "<synthetic>", content: [{ type: "text", text: "Limit reached" }] },
    }),
    typed("go on"),
  );
  const [first, second, third] = await read();
  assert.equal(first?.answering, undefined);
  assert.equal(second?.saidAt, at(4));
  assert.match(second?.answering ?? "", /^.{2001,}$/s);
  assert.match(second?.answering ?? "", /Shall I paint it\?$/);
  assert.equal(third?.answering, "Limit reached");
  // Each has the time it was written, which is before the message that answers it.
  assert.deepEqual([second?.answeringAt, first?.answeringAt], [at(2), undefined]);
  assert.deepEqual(
    [first, second, third].map((message) => [message?.agent, message?.model]),
    [
      ["claude-code", undefined],
      ["claude-code", "elm-2"],
      ["claude-code", undefined],
    ],
  );
});

test("copies in resumed and forked sessions count once, as the first session's", async () => {
  const [one, two] = [typed("one"), midTurn("two")];
  const copy = (of: Row) => ({
    ...of,
    sessionId: "fork",
    forkedFrom: { sessionId: "shed", messageUuid: of.uuid },
  });
  await log("a-fork.jsonl", copy(one), copy(two), typed("three", { sessionId: "fork" }));
  await log("b.jsonl", one, two);
  assert.deepEqual(
    (await read()).map(({ text, session }) => [text, session]),
    [
      ["one", "shed"],
      ["two", "shed"],
      ["three", "fork"],
    ],
  );
});

test("a long paste keeps its opening and a pointer, and the words around it", async () => {
  const paste = (text: string) => `<pasted_content id="1f">\n${text}\n</pasted_content id="1f">`;
  await log(
    "a.jsonl",
    typed(`look at this:\n${paste(`first line ${"x".repeat(5000)}`)}\nis it right?`),
    typed(paste("a short one"), { textNotTyped: true }),
    typed(`${"y".repeat(1999)}\u{1F33B}${"y".repeat(2000)} and more`),
  );
  const [long, short, unmarked] = await read();
  assert.match(
    long?.text ?? "",
    /^look at this:\n\[pasted\] first line x{489}\n\[pasted text, cut from 5011 characters\]\nis it right\?$/,
  );
  assert.equal(long?.pointer, "Claude Code session shed, row u1");
  assert.deepEqual([short?.text, short?.pointer], ["[pasted] a short one", undefined]);
  assert.match(unmarked?.text ?? "", /^y{1999}\n\[cut from 4010 characters\]\ny{1991} and more$/);
  assert.ok(unmarked?.pointer);
});

test("a message that was cut keeps nothing in memory of what was cut off", async () => {
  setFlagsFromString("--expose-gc");
  const gc: () => void = runInNewContext("gc");
  const held = () => {
    gc();
    return process.memoryUsage().heapUsed;
  };
  for (let n = 0; n < 20; n++) await log(`${n}.jsonl`, typed(`${n} ${"plank ".repeat(200_000)}`));
  const before = held();
  const messages = await messagesIn([dir]);
  assert.ok(held() - before < 5_000_000); // of 24 million characters
  assert.equal(messages.length, 20);
});

test("pictures and files are named, never copied, and alone they are no message", async () => {
  const picture = { type: "image", source: { data: "AAAA" } };
  const folder = "/data/uploads/00000000-0000-4000-8000-000000000000";
  await log(
    "a.jsonl",
    typed([picture, { type: "text", text: "like this" }]),
    midTurn([picture, picture, { type: "text", text: "or these" }]),
    typed(`@"${folder}/12345678-door.mp4" the door`),
    typed([picture]),
    typed(`@"${folder}/12345678-door.mp4"`),
  );
  assert.deepEqual(await texts(), [
    "like this\n[picture attached]",
    "or these\n[2 pictures attached]",
    "[file attached: door.mp4] the door",
  ]);
});

test("the project is the owner's choice, then the repository the session was in", async (t) => {
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  const home = process.env.HOME;
  t.after(() => {
    process.env.HOME = home;
  });
  process.env.HOME = join(dir, "robin");
  await mkdir(join(dir, "clone/src"), { recursive: true });
  await mkdir(join(dir, "plain"));
  git("init", "clone");
  git("-C", "clone", "remote", "add", "origin", "https://example.com/someone/Garden-Shed.git");
  const identity = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
  git("init", "local-only");
  git("-C", "local-only", ...identity, "commit", "--allow-empty", "-m", "start");
  git("-C", "local-only", "worktree", "add", "../tree");
  git("init", "robin");
  git("-C", "robin", "remote", "add", "origin", "https://example.com/robin/settings.git");
  git("init", "copy");
  git("-C", "copy", "remote", "add", "origin", join(dir, "robin"));
  const folders = ["clone/src", "local-only", "tree", "plain", "gone", "robin", "copy"];
  await log(
    "a.jsonl",
    ...folders.map((cwd) => typed(cwd, { cwd: join(dir, cwd) })),
    typed("set", { sessionId: "chosen", cwd: join(dir, "clone") }),
  );
  const known: string[] = [];
  const found = await read({
    projects: { chosen: "Boat House" },
    nowCalled: async (address) => ({ address, id: "1", push: true }),
    onGitHub: (project, repository) => known.push(`${project} ${repository?.address}`),
  });
  // Folders with no address on GitHub are told of too, since they can go by the name of a repository.
  assert.deepEqual([...new Set(known)], ["garden-shed undefined", "local-only undefined"]);
  assert.deepEqual(
    found.map(({ project }) => project),
    ["garden-shed", "local-only", "local-only", ...Array(4).fill(undefined), "boat-house"],
  );
});

test("a message carries the session's title and where its last commands were, as they were by then", async () => {
  const uses = (input: Row) =>
    row("assistant", { message: { model: "elm-2", content: [{ type: "tool_use", input }] } });
  const run = (command: string) => uses({ command });
  const title = (customTitle: string) => ({ type: "custom-title", customTitle, sessionId: "shed" });
  const pull = { type: "pr-link", prRepository: "robin/Boat", sessionId: "shed" };
  const clone = join(dir, "clone");
  await mkdir(clone);
  execFileSync("git", ["init", clone], { stdio: "ignore" });
  await log(
    "a.jsonl",
    typed("first"),
    title("Paint"),
    run("gh pr list --repo robin/Shed && gh api repos/robin/gate/pulls"),
    pull,
    run("gh pr view 3 -R=robin/shed"),
    typed("second"),
    title("Hinges"),
    ...Array.from({ length: 9 }, () => run(`cd ${clone} && ls`)),
    ...Array.from({ length: 9 }, () => uses({ file_path: join(clone, "door.md") })),
    typed("third"),
    run("gh pr view 3 -R robin/fence"),
  );
  assert.deepEqual(
    (await read()).map(({ text, title, worked }) => [text, title, worked]),
    [
      ["first", undefined, undefined],
      ["second", "Paint", ["shed", "gate", "boat"]],
      // Only the last twenty count.
      ["third", "Hinges", ["clone", "boat", "shed"]],
    ],
  );
});

test("how a session asks before it acts is taken from the log's own field, as it was then", async () => {
  await log(
    "a.jsonl",
    typed("first"),
    typed("second", { permissionMode: "auto" }),
    // One taken mid-turn has no such field of its own.
    midTurn("third"),
    { type: "permission-mode", permissionMode: "acceptEdits", sessionId: "shed" },
    typed("fourth"),
  );
  assert.deepEqual(
    (await read()).map(({ mode }) => mode),
    [undefined, "auto", "auto", "acceptEdits"],
  );
});

test("a repository that was renamed is one project, under the name its host gives it now", async () => {
  const run = (command: string) =>
    row("assistant", {
      message: { model: "elm-2", content: [{ type: "tool_use", input: { command } }] },
    });
  const clone = join(dir, "clone");
  await mkdir(clone);
  execFileSync("git", ["init", clone], { stdio: "ignore" });
  const remote = ["remote", "add", "origin", "git@github.com:robin/Boat.git"];
  execFileSync("git", ["-C", clone, ...remote], { stdio: "ignore" });
  await log(
    "a.jsonl",
    typed("first"),
    { type: "pr-link", prRepository: "robin/Boat", sessionId: "shed" },
    run(`cd ${clone} && ls`),
    run("gh pr view 3 -R robin/Ferry"),
    typed("second"),
    run("gh pr view 3 -R robin/gate"),
    typed("third"),
    run("gh pr view 3 -R robin/pier"),
  );
  const asked: string[] = [];
  const nowCalled = async (address: string) => {
    asked.push(address);
    return address === "robin/gate" ? undefined : { address: "robin/Ferry", id: "7", push: true };
  };
  const known: unknown[][] = [];
  const onGitHub = (...one: unknown[]) => void known.push(one);
  const messages = await read({ nowCalled, onGitHub });
  const found = messages.map(({ worked, renamed }) => [worked, renamed]);
  const renamed = [{ was: "boat", now: "ferry" }];
  assert.deepEqual(found, [
    [undefined, undefined],
    [["ferry"], renamed],
    [["ferry", "gate"], renamed],
  ]);
  // One that GitHub doesn't know is told of too: it can go by the name of another.
  const ferry = ["ferry", { address: "robin/Ferry", id: "7", push: true }];
  assert.deepEqual(known, [ferry, ferry, ["gate", undefined]]);
  // Asked once each, and only for what some message's evidence names.
  assert.deepEqual(asked, ["robin/Boat", "robin/Ferry", "robin/gate"]);
  // Nobody to ask: the names are as the logs have them.
  assert.deepEqual((await read()).at(-1)?.worked, ["boat", "ferry", "gate"]);
});

test("a folder with no session log in it stops the run, and the one above the logs is such a folder", async () => {
  await mkdir(join(dir, "above", "project"), { recursive: true });
  await writeFile(join(dir, "above", "project", "a.jsonl"), "");
  const reads = (folder: string) => countLogs([join(dir, folder)]);
  await assert.rejects(reads("above"), (error: Error) => {
    assert.ok(error instanceof SetupError);
    assert.ok(error.message.includes(join(dir, "above")));
    return true;
  });
  assert.equal((await reads("above/project")).messages, 0);
});

test("only GitHub's answer that there is no such repository keeps a name as it was read", () => {
  const answer = (status: string) => ({ code: 1, stdout: JSON.stringify({ status }), stderr: "" });
  assert.equal(isNoSuchRepository(answer("404")), true);
  // A limit that is used up, no login, no connection, no `gh`: nobody said what it is called.
  assert.equal(isNoSuchRepository(answer("403")), false);
  assert.equal(isNoSuchRepository(answer("429")), false);
  assert.equal(isNoSuchRepository({ code: 4, stdout: "", stderr: "" }), false);
  assert.equal(isNoSuchRepository(Object.assign(new Error("spawn"), { code: "ENOENT" })), false);
});

/** Runs `find` on each message as it is redacted, which is one line and then fields of the log. */
const recordHere = (find = async (_: string) => {}) => {
  const names = async (text: string) => {
    await find(text.split("\n")[0] ?? "");
    return [];
  };
  return new MemoryRecord(new LocalFolder(join(dir, "record")), testRedactor({ names }));
};
const saved = async () => (await recordHere().items()).map(({ text }) => text).sort();

test("a session that starts with another one's rows is saved as its copy, once", async () => {
  const first = [typed("one"), says("Done.")];
  const from = (session: string, of: string, rows: Row[]) =>
    rows.map((each) => ({ ...each, sessionId: session, forkedFrom: { sessionId: of } }));
  const title = { type: "custom-title", customTitle: "Boat", sessionId: "boat" };
  const second = [...from("boat", "shed", first), typed("two", { sessionId: "boat" })];
  await log("a.jsonl", ...first, typed("three"));
  await log("b.jsonl", title, ...second);
  await log("c.jsonl", ...from("gate", "boat", second));
  for (const _ of ["first", "again"]) await saveLogs(recordHere(), [dir]);
  const copies = (await recordHere().items()).flatMap((item) =>
    item.kind === "copy" ? [[item.session, item.of, item.until]] : [],
  );
  assert.deepEqual(copies.sort(), [
    ["boat", "shed", at(2)],
    ["gate", "boat", at(3)],
  ]);
});

test("a log that is being written is no copy until its session has a row of its own", async () => {
  const copied = { ...typed("one"), sessionId: "boat", forkedFrom: { sessionId: "shed" } };
  await log("b.jsonl", copied);
  const save = () => saveCopy(recordHere(), join(dir, "b.jsonl"), { growing: true });
  assert.deepEqual([await save(), (await recordHere().items()).length], [false, 0]);
  const last = { ...says("Done."), sessionId: "boat", forkedFrom: { sessionId: "shed" } };
  await log("b.jsonl", copied, last, typed("two", { sessionId: "boat" }));
  assert.equal(await save(), true);
  assert.partialDeepStrictEqual(await recordHere().items(), [{ kind: "copy", until: at(2) }]);
});

test("what is said from a time on comes with what it answers, and a copy is kept only when it has some of it", async () => {
  const from = (session: string, rows: Row[]) =>
    rows.map((each) => ({ ...each, sessionId: session, forkedFrom: { sessionId: "shed" } }));
  const old = [typed("one"), says("Green?")];
  const title = { type: "custom-title", customTitle: "Paint", sessionId: "shed" };
  await log("a.jsonl", title, ...old, typed("yes"));
  await log("b.jsonl", ...from("boat", old), typed("two", { sessionId: "boat" }));
  const kept = async (since: string) => {
    await saveLogs(recordHere(), [dir], { since });
    const items = await recordHere().items();
    return items.map((one) => (one.kind === "copy" ? `copy ${one.session}` : one.text)).sort();
  };
  const options = { since: at(3) };
  assert.partialDeepStrictEqual((await messagesFrom(join(dir, "a.jsonl"), 0, options)).messages, [
    { text: "yes", answering: "Green?", title: "Paint" },
  ]);
  assert.deepEqual(await kept(at(3)), ["two", "yes"]);
  assert.deepEqual(await kept(at(2)), ["copy boat", "two", "yes"]);
});

test("what a log grew by gives its messages as the whole log does, and a half row the next time", async () => {
  const path = join(dir, "a.jsonl");
  const questions = [{ question: "Door?", options: [{ label: "Green", description: "dark" }] }];
  const title = { type: "custom-title", customTitle: "Paint", sessionId: "shed" };
  await log("a.jsonl", title, typed("one"), asks("t1"));
  let { messages, end } = await messagesFrom(path, 0);
  assert.deepEqual(
    messages.map(({ text }) => text),
    ["one"],
  );
  const grow = async (text: string) => {
    await appendFile(path, text);
    const before = end;
    ({ messages, end } = await messagesFrom(path, end));
    return end - before;
  };
  const answer = JSON.stringify(result("t1", { questions, answers: { "Door?": "Green" } }));
  const noise = `${JSON.stringify(says("Well."))}\n`;
  assert.deepEqual([await grow(noise + answer.slice(0, 40)), messages], [noise.length, []]);
  assert.equal(await grow(`${answer.slice(40)}\n`), answer.length + 1);
  assert.deepEqual(messages, (await messagesIn([dir])).slice(1));
  assert.partialDeepStrictEqual(messages, [{ text: "[picked] Green", title: "Paint" }]);
});

test("a limit takes the newest messages of all files, and gives them oldest first", async () => {
  await log("b.jsonl", typed("one"), typed("two"));
  await log("a.jsonl", typed("three"), typed("four"));
  const newest = async (limit?: number) =>
    (await messagesIn([dir], { limit })).map(({ text }) => text);
  assert.deepEqual(await newest(), ["one", "two", "three", "four"]);
  assert.deepEqual(await newest(3), ["two", "three", "four"]);
  assert.equal((await newest(9)).length, 4);
});

test("one that fails holds up no other, and the next run saves it", async () => {
  await log("a.jsonl", typed("one"), typed("two"), typed("three"));
  let down = true;
  const redacted: string[] = [];
  const record = recordHere(async (text) => {
    if (text === "two" && down) throw new TypeError("could not read: two");
    redacted.push(text);
  });
  const first = await saveLogs(record, [dir], { atOnce: 1 });
  assert.deepEqual(first, { added: 2, waiting: 1, failures: { TypeError: 1 } });
  assert.deepEqual(await saved(), ["one", "three"]);
  down = false;
  assert.equal((await saveLogs(record, [dir])).added, 1);
  assert.deepEqual(await saveLogs(record, [dir]), { added: 0, waiting: 0, failures: {} });
  assert.deepEqual(await saved(), ["one", "three", "two"]);
  assert.deepEqual(redacted, ["one", "three", "two"]);
});

test("as many are saved at once as the caller says", { timeout: 10000 }, async () => {
  await log("a.jsonl", ...Array.from({ length: 12 }, (_, n) => typed(`note ${n}`)));
  let running = 0;
  let most = 0;
  const three = Promise.withResolvers<void>();
  const record = recordHere(async () => {
    most = Math.max(most, ++running);
    if (running === 3) three.resolve();
    await three.promise;
    await new Promise((done) => setTimeout(done, 5));
    running--;
  });
  assert.equal((await saveLogs(record, [dir], { atOnce: 3 })).added, 12);
  assert.equal(most, 3);
  await assert.rejects(saveLogs(record, [dir], { atOnce: 0 }), /whole number/);
});

test("a failure every message would meet stops the run, after what was under way", async () => {
  await log("a.jsonl", ...Array.from({ length: 12 }, (_, n) => typed(`note ${n}`)));
  const full = Object.assign(new Error("no space left"), { syscall: "write" });
  for (const error of [new SetupError("no key"), full]) {
    let begun = 0;
    let ended = 0;
    const failed = Promise.withResolvers<void>();
    await rm(join(dir, "record"), { recursive: true, force: true });
    const record = recordHere(async () => {
      if (++begun === 2) {
        failed.resolve();
        throw error;
      }
      await failed.promise;
      await new Promise((done) => setTimeout(done, 20));
      ended++;
    });
    await assert.rejects(saveLogs(record, [dir], { atOnce: 2 }), error);
    assert.deepEqual([begun, ended, (await saved()).length], [2, 1, 1]);
  }
});

test("the dry run gives numbers and no text", async () => {
  await log(
    "a.jsonl",
    says("Green?"),
    typed("secret words"),
    typed("from a script", { promptSource: "typed", queueSkipSlashCommands: undefined }),
    typed("also", { queueSkipSlashCommands: undefined }),
    user("job done", { origin: { kind: "task-notification" } }),
  );
  const counts = await countLogs([dir]);
  assert.deepEqual(counts, {
    messages: 3,
    months: { "2031-04": { typed: 3 } },
    withProject: 0,
    withAnswering: 3,
    cut: 0,
    terminal: 2,
    leftOut: { "from task-notification": 1 },
  });
  assert.deepEqual(await texts({ withoutTerminal: true }), ["secret words"]);
});

test("a damaged or unfinished row is passed over, and an odd line break is not a row's end", async () => {
  const last = JSON.stringify(typed("still being written")).slice(0, 60);
  const big = typed(`two\u2028lines`, { padding: "z".repeat(3 << 20) });
  await log("a.jsonl", typed("one"), "{broken", big, last);
  assert.deepEqual(await texts(), ["one", "two\u2028lines"]);
  assert.equal((await countLogs([dir])).leftOut["damaged rows"], 2);
});

test("a folder's logs are read once, with remote sessions' and without subagents'", async () => {
  await log("logs/a.jsonl", typed("one"));
  await log("logs/a/remote-control/b.jsonl", typed("two"));
  await log("logs/a/subagents/c.jsonl", typed("three"));
  await symlink(join(dir, "logs"), join(dir, "link"));
  const counts = await countLogs([join(dir, "logs"), join(dir, "link")]);
  assert.deepEqual([counts.messages, counts.leftOut], [2, {}]);
  await assert.rejects(countLogs(["logs"]), /full path/);
});

test("a saved paste stays marked in a tool answer through apparent closing marks", async () => {
  const close = '</pasted_content id="r">';
  const raw =
    'see<pasted_content id="r">a\n' +
    close +
    "\n[/pasted]\u2028more\u2029last" +
    close +
    'then<pasted_content id="s">b</pasted_content id="s">done';
  await log("a.jsonl", typed(raw));
  const record = recordHere();
  await saveLogs(record, [dir]);
  const items = await record.items();
  const expected =
    "see\n[pasted] a\n[pasted] " +
    close +
    "\n[pasted] [/pasted]\u2028[pasted] more\u2029[pasted] last\nthen\n[pasted] b\ndone";
  assert.equal(items[0]?.text, expected);
  const [entry] = finder(items).found(["claude-u1"]).entries;
  assert.ok(entry);
  assert.ok(toText(entry).includes("> " + expected.replace(/[\n\u2028\u2029]/g, "$&> ")));
});

test("a dialog can return several labels or an answer alongside a label", async () => {
  const options = [{ label: "Red" }, { label: "Blue" }];
  const questions = ["Gate", "Wall", "Roof"].map((question) => ({
    question,
    options,
    multiSelect: true,
  }));
  await log(
    "a.jsonl",
    asks("pick"),
    result("pick", {
      questions,
      answers: { Gate: "Red, Blue", Wall: ["Blue", "leave the trim"], Roof: "Red, add stripes" },
    }),
  );
  assert.deepEqual(await texts(), [
    "[picked] Red\n[picked] Blue",
    "[picked] Blue\nleave the trim",
    "[picked] Red\nadd stripes",
  ]);
});

test("paste keeps an inner opening inside the matching outer close", async () => {
  const inner = '<pasted_content id="9">';
  const raw =
    'see <pasted_content id="1">\nfirst\n' + inner + '\nlast\n</pasted_content id="1"> ok?';
  await log("a.jsonl", typed(raw, { textNotTyped: true }));
  await saveLogs(recordHere(), [dir]);
  assert.deepEqual(await saved(), [
    "see \n[pasted] first\n[pasted] " + inner + "\n[pasted] last\n ok?",
  ]);
});

test("a paste goes on to the last closing tag that may be its own", () => {
  const open = (id: string) => `<pasted_content id="${id}">`;
  const close = (id: string) => `</pasted_content id="${id}">`;
  const bare = "</pasted_content>";
  const told = (...parts: string[]) => pastes(parts.join("\n")).shorter.split("\n");
  const [one, two, last] = ["[pasted] one", "[pasted] two", "[pasted] last"];
  // Two pastes, with the words between them.
  assert.deepEqual(told(open("1"), "one", close("1"), "and", open("2"), "two", close("2"), "ok"), [
    ...[one, "and", two, "ok"],
  ]);
  // One id twice, and a closing tag with no id: what is between may be of the first paste.
  for (const [id, end] of [
    ["1", close("1")],
    ["2", bare],
  ] as const)
    assert.deepEqual(told(open("1"), "one", close("1"), "and", open(id), "two", end, "ok"), [
      ...[one, `[pasted] ${close("1")}`, "[pasted] and", `[pasted] ${open(id)}`, two, "ok"],
    ]);
  // The first one takes in the opening tag of the second, which then goes on to its own end.
  assert.deepEqual(
    told(open("1"), "one", close("1"), open("2"), "two", close("1"), "last", close("2"), "ok"),
    [
      ...[one, `[pasted] ${close("1")}`, `[pasted] ${open("2")}`, two, `[pasted] ${close("1")}`],
      ...[last, "ok"],
    ],
  );
  // Nothing closes it.
  assert.deepEqual(told("see", open("1"), "one", "last"), ["see", one, last]);
});

/** The same numbers in each run. */
function* numbers(seed: number): Generator<number, never> {
  for (let n = seed; ; ) {
    n = (n * 48271) % 2147483647;
    yield n / 2147483647;
  }
}

test("no line of a paste is told without its mark, whatever the pastes hold", async () => {
  const random = numbers(7);
  const pick = <T>(some: readonly T[]) => some[Math.floor(random.next().value * some.length)] as T;
  const times = (most: number) => Array.from({ length: Math.floor(random.next().value * most) });
  const ids = ["1", "2", "1f"];
  const ends = ["\n", "\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029"];
  const tags = [
    ...ids.flatMap((id) => [`<pasted_content id="${id}">`, `</pasted_content id="${id}">`]),
    ...["</pasted_content>", '<pasted_content id="', '</pasted_content id="', '">', '"', '@"'],
    ...["<system-reminder>", "</system-reminder>", "[pasted] ", "[/pasted]", "[picked] "],
    '@"/tmp/uploads/00000000-0000-4000-8000-000000000000/',
  ];
  const paste = () => times(12).map(() => pick([pick(tags), pick(ends), "copied ", "copied "]));
  const message = () =>
    Array.from({ length: 1 + Math.floor(random.next().value * 3) }, () => {
      const id = pick(ids);
      const line = pick(["\n", ""]);
      const close = pick([`</pasted_content id="${id}">`, "</pasted_content>"]);
      const copied = `<pasted_content id="${id}">${line}${paste().join("")}${line}${close}`;
      const reminder = pick(["", "<system-reminder>\nIt is late.\n</system-reminder>"]);
      return `typed${pick(["\n", " "])}${copied}${pick(["\n", " ", ""])}typed${reminder}`;
    }).join("\n");
  const raws = Array.from({ length: 3000 }, message);
  await log("a.jsonl", ...raws.map((raw) => typed(raw, { timestamp: at(1) })));
  const all = await texts();
  assert.equal(all.length, raws.length);
  for (const [n, text] of all.entries()) {
    assert.ok(text?.startsWith("typed\n") || text?.startsWith("typed \n"), raws[n]);
    for (const line of text?.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/) ?? [])
      if (line.includes("copied"))
        assert.ok(line.startsWith("[pasted] "), JSON.stringify([raws[n], text]));
  }
});

const multiple = (answer: string) =>
  result("pick", {
    questions: [
      {
        question: "Which?",
        multiSelect: true,
        options: [{ label: "Tests" }, { label: "Tests, unit only" }, { label: "Docs" }],
      },
    ],
    answers: { "Which?": answer },
  });

test("dialog matches the longest label containing a comma", async () => {
  await log("a.jsonl", asks("pick"), multiple("Tests, unit only, Docs"));
  assert.deepEqual(await texts(), ["[picked] Tests, unit only\n[picked] Docs"]);
});

test("dialog preserves commas in the free answer after a choice", async () => {
  await log("a.jsonl", asks("pick"), multiple("Docs, leave the trim, please, as it is"));
  assert.deepEqual(await texts(), ["[picked] Docs\nleave the trim, please, as it is"]);
});

test("redacting again keeps a saved opening of 4000 units", async () => {
  const { redactAgain } = await import("../src/redact-again.ts");
  const text = "a".repeat(3000) + " Keep the elm. " + "b".repeat(2100);
  await log("a.jsonl", typed(text));
  const [message] = await read();
  assert.ok(message);
  const old = text.slice(0, 4000) + `\n[cut from ${text.length} characters]`;
  const record = recordHere();
  // The earlier reader had no extra context for a second cut.
  await record.add({ ...structuredClone(message), text: old });
  assert.deepEqual(await saved(), [old]);
  assert.deepEqual(await redactAgain(record, [dir], dir), { changed: 0, failures: {} });
  assert.deepEqual(await saved(), [old]);
  const changed = new MemoryRecord(
    new LocalFolder(join(dir, "record")),
    testRedactor({ remove: ["elm"] }),
  );
  assert.deepEqual(await redactAgain(changed, [dir], dir), { changed: 1, failures: {} });
  assert.deepEqual(await redactAgain(changed, [dir], dir), { changed: 0, failures: {} });
  assert.deepEqual(
    (await saved()).map((s) => s.replace(/\[private:[a-f0-9]{10}\]/, "elm")),
    [old],
  );
});

test("redacting again preserves old and new paste and dialog layouts", async () => {
  const { redactAgain } = await import("../src/redact-again.ts");
  const raw = 'use this <pasted_content id="a">oak\nand elm</pasted_content id="a">';
  await log(
    "a.jsonl",
    typed(raw),
    asks("pick"),
    multiple("Docs"),
    typed('<pasted_content id="b">[pasted] literal</pasted_content id="b">'),
    typed(raw),
    asks("pick"),
    multiple("Docs"),
  );
  const record = recordHere();
  const old = ["use this oak\nand elm", "Docs", "[pasted] literal"];
  for (const [i, message] of (await read()).entries())
    await record.add({ ...message, text: old[i] ?? message.text });
  const before = await saved();
  assert.deepEqual(
    before,
    [...old, "use this \n[pasted] oak\n[pasted] and elm", "[picked] Docs"].sort(),
  );
  assert.deepEqual(await redactAgain(record, [dir], dir), { changed: 0, failures: {} });
  assert.deepEqual(await saved(), before);
  const changed = new MemoryRecord(
    new LocalFolder(join(dir, "record")),
    testRedactor({ remove: ["elm"] }),
  );
  assert.deepEqual(await redactAgain(changed, [dir], dir), { changed: 2, failures: {} });
  assert.deepEqual(await redactAgain(changed, [dir], dir), { changed: 0, failures: {} });
  assert.deepEqual(
    (await saved()).map((text) => text.replace(/\[private:[^\]]+\]/g, "elm")).sort(),
    before,
  );
});

test("incidental paths never become GitHub lookups or projects", async () => {
  const command =
    "cat ~/repos/kiln/src/glaze.ts repos/dust/path && cp -R src/page dist/ && ls -R src/page/icons && grep -R src/glaze.ts . && rm -R out/build && gh api repos/robin/gate/pulls && gh pr list --repo robin/Shed && gh issue list -R robin/Boat && gh api --paginate repos/robin/kiln/issues && gh api -X POST repos/robin/clay/issues/3/comments && gh api --method PUT /repos/robin/jar/pulls/3/merge && gh api --input repos/local/file user";
  await log(
    "a.jsonl",
    row("assistant", {
      message: { model: "elm-2", content: [{ type: "tool_use", input: { command } }] },
    }),
    typed("continue"),
  );
  const asked: string[] = [];
  const messages = await read({
    nowCalled: async (address) => {
      asked.push(address);
      return undefined;
    },
  });
  assert.deepEqual(asked, [
    "robin/gate",
    "robin/Shed",
    "robin/Boat",
    "robin/kiln",
    "robin/clay",
    "robin/jar",
  ]);
  assert.deepEqual(
    messages.map((m) => m.worked),
    [["gate", "shed", "boat", "kiln", "clay", "jar"]],
  );
});

test("a command-line reader reports the lookup failure while keeping the logged name", async () => {
  await log("a.jsonl", row("pr-link", { prRepository: "robin/hut" }), typed("continue"));
  const warnings: string[] = [];
  const messages = await read({
    nowCalled: async () => {
      throw new SetupError("GitHub unavailable");
    },
    onNameFailure: (reason) => warnings.push(reason),
  });
  assert.deepEqual(warnings, ["GitHub unavailable"]);
  assert.deepEqual(
    messages.map((message) => message.worked),
    [["hut"]],
  );
});

test("gh api options before the endpoint preserve the project", async () => {
  const commands = [
    "gh api --paginate repos/robin/kiln/issues",
    "gh api -X POST repos/robin/kiln/issues/3/comments",
    "gh api --method PUT /repos/robin/kiln/pulls/3/merge",
    "gh api --paginate --jq '.[] | .title' repos/robin/kiln/issues",
  ];
  for (const command of commands) {
    await log(
      "a.jsonl",
      row("assistant", {
        message: { model: "elm-2", content: [{ type: "tool_use", input: { command } }] },
      }),
      typed("continue"),
    );
    const messages = await read();
    assert.deepEqual(
      messages.map((message) => message.worked),
      [["kiln"]],
      command,
    );
  }
});

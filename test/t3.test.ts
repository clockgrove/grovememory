import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { connection } from "../src/connect.ts";
import { look } from "../src/hook.ts";
import { scanHistory } from "../src/history-store.ts";
import { Known, messagesAfter, messagesFrom } from "../src/logs.ts";
import { past } from "../src/past.ts";
import type { PastName } from "../src/past-tools.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { home } from "./helpers/setup.ts";

const line = (row: object) => JSON.stringify(row) + "\n";
const at = (n: number) => new Date(Date.UTC(2034, 1, 1, 0, 0, n)).toISOString();
const agents = ["claude-code", "codex", "antigravity"];
const note =
  '[T3 Code: the agent in T3 thread "fern" on linked environment "lake" sent this message, not the user.]\n\n';

test("T3 Code search, automatic connections and news follow each native prompt across a provider switch", async (t) => {
  const h = await home(t);
  const { root, settings } = h;
  const { HOME, T3CODE_HOME } = process.env;
  const dir = join(root, "desk");
  process.env.HOME = root;
  process.env.T3CODE_HOME = dir;
  t.after(() => {
    if (HOME === undefined) delete process.env.HOME;
    else process.env.HOME = HOME;
    if (T3CODE_HOME === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = T3CODE_HOME;
  });
  const dbPath = join(dir, "userdata", "statev2.sqlite");
  const brain = join(root, ".gemini/antigravity-cli/brain");
  const sessions = join(root, "sessions");
  const roots = [h.logs + "/*", sessions, brain];
  const record = join(root, "archive");
  const scan = () => scanHistory({ settings, roots, record, readers: 1, decisionsSince: false });
  const call = async (name: PastName, args: object = {}) => {
    const answer = await past(
      name,
      args,
      { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings },
      "bud",
    );
    assert.equal(answer.isError, false, answer.content[0]!.text);
    return answer.content[0]!.text;
  };
  const paths = [
    join(h.logs, "plot", "leaf.jsonl"),
    join(sessions, "2034/02/01/rollout-stem.jsonl"),
    join(brain, "bud/.system_generated/logs/transcript_full.jsonl"),
  ];
  const ids = ["leaf", "stem", "bud"];
  const inputs = ids.map((session_id, i) => ({
    session_id,
    transcript_path: paths[i]!,
    antigravity: i === 2,
    hook_event_name: "UserPromptSubmit",
  }));
  const connect = (i: number) => connection(settings, inputs[i]!, roots, "interactive");
  const prompt = (i: number, n: number, text: string, human = false) => {
    const timestamp = at(n);
    if (i === 0)
      return line({
        type: "user",
        uuid: "leaf" + n,
        entrypoint: "t3-code",
        sessionId: "leaf",
        promptSource: "sdk",
        message: { content: text },
        timestamp,
      });
    if (i === 1)
      return (
        line({
          timestamp,
          type: "event_msg",
          payload: {
            type: "task_started",
            turn_attribution: { turn_trigger: human ? "user" : "agent" },
          },
        }) +
        line({ timestamp, type: "event_msg", payload: { type: "user_message", message: text } })
      );
    return line({
      type: "USER_INPUT",
      source: "USER_EXPLICIT",
      step_index: n,
      created_at: timestamp,
      content: "<USER_REQUEST>\n" + text + "\n</USER_REQUEST>",
    });
  };
  const external = join(h.logs, "plot", "pine.jsonl");
  for (const [i, path] of paths.entries()) {
    await mkdir(dirname(path), { recursive: true });
    const header =
      i === 1
        ? line({
            type: "session_meta",
            payload: { id: "stem", source: "vscode", originator: "T3 Code", timestamp: at(0) },
          })
        : "";
    await writeFile(
      path,
      (i === 0 ? line({ type: "queue-operation", sessionId: "leaf" }) : "") +
        header +
        prompt(i, i * 10 + 1, note + "linked" + i) +
        prompt(i, i * 10 + 2, "/water scheduled" + i),
    );
  }
  await writeFile(
    external,
    line({
      type: "user",
      uuid: "nut",
      sessionId: "pine",
      promptSource: "sdk",
      timestamp: at(1),
      message: { content: "sprouts0" },
    }),
  );
  await mkdir(settings, { recursive: true });
  await scan();
  assert.match(await call("past_grep", { pattern: "scheduled0" }), /scheduled0/);
  assert.doesNotMatch(await call("past_typed"), /scheduled|linked/);
  assert.match(h.setup("", 1, true), /T3 Code: database missing/);
  await mkdir(dirname(dbPath), { recursive: true });
  using db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=WAL");
  for (const table of ["threads", "provider_threads", "messages"])
    db.exec("CREATE TABLE orchestration_v2_projection_" + table + "(payload_json TEXT)");
  const add = (table: string, row: object) =>
    db
      .prepare("INSERT INTO orchestration_v2_projection_" + table + " VALUES(?)")
      .run(JSON.stringify(row));
  db.exec(
    "CREATE TABLE projection_projects(project_id TEXT, title TEXT); INSERT INTO projection_projects VALUES ('p','Tree Nursery')",
  );
  add("threads", { id: "chat", projectId: "p", title: "Seed trays" });
  const project = (n: number, text: string, extra: object = {}) =>
    add("messages", {
      threadId: "chat",
      role: "user",
      createdAt: new Date(Date.parse(at(n)) - 400).toISOString(),
      text,
      createdBy: "user",
      creationSource: "web",
      ...extra,
    });
  for (const [i, nativeId] of ids.entries()) {
    add("provider_threads", { nativeThreadRef: { nativeId }, appThreadId: "chat" });
    project(i * 10 + 1, "linked" + i, { createdBy: "agent", creationSource: "mcp" });
    project(i * 10 + 2, "/water scheduled" + i, { scheduledTaskId: "timer" });
    project(i * 10 + 3, "sprouts" + i);
  }
  for (const [i, path] of paths.entries()) {
    assert.equal(await connect(i), false);
    assert.deepEqual((await messagesFrom(path, 0)).messages, []);
    await appendFile(path, prompt(i, i * 10 + 3, "sprouts" + i, true));
  }
  // Take in the native logs with the projection unavailable, then repair without touching them.
  process.env.T3CODE_HOME = join(root, "missing");
  await scan();
  assert.doesNotMatch(await call("past_typed"), /sprouts[02]/);
  const pending = await messagesFrom(paths[0]!, 0);
  assert.deepEqual(pending.messages, []);
  process.env.T3CODE_HOME = dir;
  assert.deepEqual(
    (await messagesFrom(paths[0]!, pending.end)).messages.map((m) => m.text),
    ["sprouts0"],
  );
  const before = await readFile(dbPath);
  const changes = db.prepare("PRAGMA data_version").get();
  await scan();
  assert.equal(await scan(), 0);
  assert.deepEqual(db.prepare("PRAGMA data_version").get(), changes);
  assert.deepEqual(await readFile(dbPath), before);
  assert.deepEqual((await messagesFrom(external, 0)).messages, []);
  const typed = await call("past_typed", { project: "tree-nursery" });
  assert.doesNotMatch(typed, /linked|scheduled|T3 Code:/);
  for (const [i, path] of paths.entries()) {
    assert.equal(await connect(i), "automatic", agents[i]);
    assert.deepEqual(
      (await messagesFrom(path, 0)).messages.map((m) => [m.text, m.project, m.title]),
      [["sprouts" + i, "tree-nursery", "Seed trays"]],
    );
    const label = agents[i] + ' "Seed trays" · person · typed';
    assert.ok(typed.includes(label), typed);
    assert.equal(typed.split("sprouts" + i).length, 2);
    const grep = await call("past_grep", { pattern: "sprouts" + i, project: "tree-nursery" });
    const find = await call("past_find", { query: "sprouts" + i, project: "tree-nursery" });
    const read = await call("past_read", {
      entry: Number(/#(\d+)/.exec(grep)![1]),
      session: ids[i],
    });
    for (const result of [grep, find, read]) assert.ok(result.includes(label), result);
    assert.ok(read.includes("linked" + i) && read.includes("scheduled" + i), read);
    assert.doesNotMatch(read, /T3 Code:/);
    assert.equal(read.split("sprouts" + i).length, 2);
  }
  // The same leading command can be human on one turn and automated on another.
  const file = paths[0]!;
  const tool =
    "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\n";
  project(31, "/water again");
  project(32, "/water again", { createdBy: "agent", creationSource: "mcp" });
  project(33, "use pump", { createdBy: "agent", creationSource: "mcp" });
  await appendFile(
    file,
    prompt(0, 31, "/water again") +
      prompt(0, 32, "/water again") +
      prompt(0, 33, tool + "use pump"),
  );
  assert.equal(await scan(), 1);
  const repeated = await call("past_grep", { pattern: "water again" });
  assert.equal(repeated.split("water again").length, 3, repeated);
  assert.equal(repeated.split("person · typed").length, 2, repeated);
  const pump = await call("past_grep", { pattern: "use pump" });
  assert.match(pump, /use pump/);
  assert.doesNotMatch(pump, /T3 Code:|person · typed/);
  assert.deepEqual(
    (await messagesFrom(file, 0)).messages.map((m) => m.text),
    ["sprouts0", "/water again"],
  );
  const news = async (i: number) => {
    const result = await look(inputs[i]!, roots, settings, async () => testRedactor());
    await result?.saved();
    return result?.text ?? "";
  };
  for (const i of ids.keys()) await news(i);
  await appendFile(
    external,
    line({
      type: "user",
      uuid: "cone",
      sessionId: "pine",
      origin: { kind: "human" },
      timestamp: at(40),
      message: { content: "mist the trays" },
    }),
  );
  for (const i of ids.keys()) assert.match(await news(i), /mist the trays/);

  const command =
    "<command-message>review</command-message><command-name>/review</command-name><command-args>check apples</command-args>";
  project(41, "/review check apples");
  await appendFile(file, prompt(0, 41, command));
  process.env.T3CODE_HOME = join(root, "missing");
  assert.doesNotMatch(await news(1), /check apples/);
  process.env.T3CODE_HOME = dir;
  assert.match(await news(1), /check apples/);
  assert.doesNotMatch(await news(1), /check apples/);
  assert.equal((await messagesFrom(file, 0)).messages.at(-1)?.text, "/review check apples");

  project(42, "/review check pears", { scheduledTaskId: "clock" });
  await appendFile(file, prompt(0, 42, command.replace("apples", "pears")));
  assert.equal((await messagesFrom(file, 0)).messages.at(-1)?.text, "/review check apples");

  const codex = paths[1]!;
  for (const [i, trigger] of ["goal", "queue", "agent", undefined].entries()) {
    const text = "steer" + i;
    project(42 + i, text);
    await appendFile(
      codex,
      prompt(1, 42 + i, text).replace(
        '"turn_trigger":"agent"',
        trigger ? '"turn_trigger":"' + trigger + '"' : "",
      ),
    );
  }
  await appendFile(codex, prompt(1, 46, "resume here", true));
  assert.deepEqual(
    (await messagesFrom(codex, 0)).messages.map((m) => m.text),
    ["sprouts1", "steer0", "steer1", "steer2", "steer3", "resume here"],
  );

  const agy = paths[2]!;
  project(47, "pick plums", { createdAt: at(47).replace(".000", ".300") });
  await appendFile(
    agy,
    prompt(2, 47, "pick plums").replace(".000Z", "Z") + prompt(2, 48, "outside"),
  );
  await appendFile(
    join(dirname(brain), "history.jsonl"),
    line({
      conversationId: "bud",
      display: "outside",
      timestamp: Date.parse(at(48)),
      workspace: "/garden/terrace",
    }),
  );
  assert.deepEqual(
    (await messagesFrom(agy, 0)).messages.map((m) => m.text),
    ["sprouts2", "pick plums", "outside"],
  );
  await scan();
  const all = await call("past_typed");
  assert.doesNotMatch(all, /check pears/);
  for (const text of [
    "check apples",
    "steer0",
    "steer1",
    "steer2",
    "steer3",
    "resume here",
    "pick plums",
    "outside",
  ])
    assert.ok(all.includes(text), all);

  const known = new Known();
  for (const i of [0, 2]) {
    const path = paths[i]!;
    const before = await messagesFrom(path, 0, { known });
    project(50 + i, "late" + i);
    await appendFile(path, prompt(i, 50 + i, "late" + i));
    const next = await messagesFrom(path, before.end, { known });
    assert.deepEqual(
      next.messages.map((m) => m.text),
      ["late" + i],
    );
    await appendFile(path, prompt(i, 54 + i, "delayed" + i));
    const pending = await messagesFrom(path, next.end, { known });
    assert.deepEqual(pending.messages, []);
    await scan();
    assert.doesNotMatch(await call("past_typed"), new RegExp("delayed" + i));
    project(54 + i, "delayed" + i);
    known.retryFolders();
    assert.deepEqual(
      (await messagesFrom(path, pending.end, { known })).messages.map((m) => m.text),
      ["delayed" + i],
    );
    await scan();
    assert.match(await call("past_typed"), new RegExp("delayed" + i));
  }

  for (const i of [0, 2]) {
    const path = paths[i]!;
    const from = (await readFile(path)).length;
    const n = 60 + i * 3;
    project(n, "before stop");
    project(n + 2, "after stop");
    await appendFile(
      path,
      prompt(i, n, "before stop") +
        prompt(i, n + 1, "[Request interrupted by user]") +
        prompt(i, n + 2, "after stop"),
    );
    const size = (await readFile(path)).length;
    const batch = await messagesFrom(path, from);
    assert.deepEqual(
      batch.messages.map((m) => m.text),
      ["before stop", "after stop"],
    );
    assert.equal(batch.end, size);
    assert.deepEqual((await messagesFrom(path, batch.end)).messages, []);
    let confirmed = size;
    const news = await messagesAfter(path, from, {}, (end) => {
      confirmed = end;
    });
    assert.deepEqual(
      news.map((m) => m.text),
      ["before stop", "after stop"],
    );
    assert.equal(confirmed, size);
  }
});

test("T3 Code setup reports unknown, locked and damaged databases without blocking native reads", async (t) => {
  const h = await home(t);
  const path = join(h.root, ".t3/userdata/statev2.sqlite");
  await mkdir(dirname(path), { recursive: true });
  {
    using db = new DatabaseSync(path);
    db.exec("CREATE TABLE other(id)");
    assert.match(h.setup("", 1, true), /T3 Code: .*unknown/);
    db.exec("BEGIN EXCLUSIVE");
    assert.match(h.setup("", 1, true), /T3 Code: .*locked/);
  }
  await rm(path);
  await writeFile(path, "broken sqlite file");
  assert.match(h.setup("", 1, true), /T3 Code: .*damaged/);
});

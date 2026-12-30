import assert from "node:assert/strict";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { assessments, JUDGES } from "../src/acted.ts";
import { day, said as seed } from "./helpers/items.ts";
import { unread } from "../src/decide.ts";
import { explain } from "../src/explain.ts";
import { outagesOf } from "../src/outages.ts";
import { SetupError } from "../src/failure.ts";
import { DaySpending, feed, type Options, oneAtATime, onlyFeeder } from "../src/feed.ts";
import { summaryOf } from "../src/item-summary.ts";
import { switches } from "../src/connect.ts";
import { type Item, SkippedItem, toMarkdown } from "../src/items.ts";
import type { Models } from "../src/models.ts";
import { nameFinder } from "../src/names.ts";
import { MemoryRecord } from "../src/record.ts";
import type { Clock } from "../src/retry.ts";
import { LocalFolder } from "../src/storage.ts";
import { type Ask, openServer, Sync } from "../src/sync.ts";
import { Event, type NewEvent, Usage } from "../src/usage.ts";
import { isListed, standings } from "../src/view.ts";
import { watchLogs } from "../src/watch.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";
import { strays } from "./helpers/strays.ts";
import { FakeSocket } from "./helpers/socket.ts";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2031-04-01T09:00:00.000Z");
/** What each call costs. */
const USD = 0.25;

/** A feeder with its folders, its models and a clock that stands still until it is moved. */
async function world(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "feed-"));
  const [logs, settings] = [join(root, "logs"), join(root, "settings")];
  for (const folder of [logs, settings]) await mkdir(folder);
  await writeFile(join(logs, "other.jsonl"), "");

  /** Those that wait for something to be so. It is asked at everything that the feeder does. */
  const waits = new Set<() => void>();
  const something = () => {
    for (const check of waits) check();
  };
  const until = (isSo: () => boolean) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        waits.delete(check);
        reject(new Error(`Feeder did not reach ${isSo}`));
      }, 10_000);
      const check = () => {
        if (!isSo()) return;
        clearTimeout(timer);
        waits.delete(check);
        resolve();
      };
      waits.add(check);
      check();
    });

  let time = START;
  const timers: { at: number; call: () => void }[] = [];
  const clock: Clock = {
    now: () => new Date(time),
    after(ms, call) {
      const timer = { at: time + ms, call };
      timers.push(timer);
      something();
      return () => void (timers.includes(timer) && timers.splice(timers.indexOf(timer), 1));
    },
  };
  const move = (ms: number) => {
    time += ms;
    for (const timer of timers.filter(({ at }) => at <= time)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.call();
    }
  };

  const { models: known, asked } = scripted({
    writes: {
      "paint it green": [{}],
      "wait until it is dry": [{ lasts: "until", until: "it is dry" }],
    },
  });
  /** What each call was about, and what is to happen in one before it answers. */
  const calls: string[] = [];
  const during = { call: async (_what: string): Promise<void> => {} };
  const openModels: Options["openModels"] = async (spent): Promise<Models> => ({
    ...known,
    async answer(model, ask) {
      const before = asked.length;
      const answer = await known.answer(model, ask);
      const what = asked.length > before ? (asked.at(-1)?.what ?? "") : "names";
      calls.push(what);
      something();
      await during.call(what);
      spent(model, USD);
      return answer;
    },
  });

  /** A server that takes all it is sent, unless it is down. */
  const server = {
    ...{ isDown: false, compared: 0, refused: 0 },
    line: new FakeSocket(),
    /** What is to happen before it answers. */
    during: async (_path: string): Promise<void> => {},
    sent: new Map<string, string>(),
    said: [] as Item[],
  };
  const ask: Ask = async (path, init) => {
    await server.during(path);
    if (server.isDown) {
      if (path === "/v1/files") server.refused++;
      something();
      throw new TypeError();
    }
    if (init?.body !== undefined) server.sent.set(path.slice("/v1/".length), init.body);
    if (path === "/v1/files") server.compared++;
    something();
    const one = server.said.find(({ id }) => path === `/v1/items/${id}`);
    if (one) return new Response(toMarkdown(one));
    return Response.json(path.startsWith("/v1/items") ? server.said.map(summaryOf) : {});
  };

  const storage = new LocalFolder(join(root, "record"));
  const withServer: Partial<Options> = {
    server: {
      ask: async () => ask,
      async open() {
        if (server.isDown) throw Object.assign(new Error(), { name: "NoConnection" });
        server.line = new FakeSocket();
        return server.line.asWebSocket();
      },
    },
    hearRecord: (...heard) => storage.watch(...heard),
  };
  const openRecord = (models: Models) =>
    new MemoryRecord(storage, testRedactor({ finder: nameFinder(models, {}) }));
  const items = () => new MemoryRecord(storage, testRedactor()).items();
  const events: NewEvent[] = [];
  class Heard extends Usage {
    override async add(...some: NewEvent[]) {
      events.push(...some);
      something();
    }
  }
  const said: string[] = [];
  const say = (line: string) => {
    said.push(line);
    something();
  };
  /** How many messages were typed. Each is said a minute after the one before. */
  let typed = 0;
  const type = (content: string, after = 0) => {
    const row = {
      ...{ type: "user", uuid: `u${++typed}`, sessionId: "a", isSidechain: false },
      timestamp: new Date(START + after + typed * 60_000).toISOString(),
      ...{ origin: { kind: "human" }, promptSource: "queued", queueSkipSlashCommands: true },
      message: { role: "user", content },
    };
    return appendFile(join(logs, "a.jsonl"), `${JSON.stringify(row)}\n`);
  };

  let ending = new AbortController();
  let running: Promise<void> = Promise.resolve();
  const start = (more: Partial<Options> = {}) => {
    ending = new AbortController();
    const usage = new Heard(new LocalFolder(join(root, "usage")), "feeder");
    const others = { nowCalled: async () => undefined, happened: async () => [] };
    running = feed(
      {
        ...{ folders: [logs], settings, openModels, openRecord, openSearch: async () => search },
        ...{ ...others, clock, usage, say, ...more },
      },
      ending.signal,
    );
    return running;
  };
  const stop = async () => {
    ending.abort();
    await running;
  };
  t.after(async () => {
    during.call = async () => {};
    await stop().catch(() => {});
    await rm(root, { recursive: true });
  });
  /** What the last health event says waits for a step. */
  const behind = (step: string) =>
    events
      .flatMap((event) => (event.kind === "health" && event.behind) || [])
      .findLast((one) => one.step === step)?.waiting;
  const steps = () =>
    events.filter((event): event is Event & { kind: "dream_step" } => event.kind === "dream_step");
  const did = (step: string) =>
    steps().reduce((sum, one) => sum + (one.step === step ? one.did : 0), 0);
  return {
    ...{
      openModels,
      logs,
      settings,
      until,
      clock,
      move,
      timers,
      calls,
      during,
      items,
      events,
      said,
      type,
    },
    ...{ start, stop, behind, did, abort: () => ending.abort(), storage, server, withServer },
  };
}

test("what is asked for during a run makes exactly one more after it", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  let runs = 0;
  const { ask, over } = oneAtATime(async () => {
    if (++runs === 1) await promise;
  });
  for (const _ of "abc") ask();
  await Promise.resolve();
  for (const _ of "abc") ask();
  resolve();
  await over();
  assert.equal(runs, 2);
});

test("a log that grows is read into the record, and nothing is paid for again after a restart", async (t) => {
  const { type, start, stop, until, did, behind, items, calls } = await world(t);
  const listed = async () =>
    [...standings(await items()).values()].filter(isListed).map(({ decision }) => decision.text);
  await type("paint it green");
  start();
  await until(() => did("decisions") === 1); // with nothing more typed in its session
  assert.deepEqual(await listed(), ["paint it green"]);
  await type("go on");
  // The first is looked at again, and the second for the first time.
  await until(() => did("decisions") === 3 && behind("messages") === 0);
  await stop();
  assert.deepEqual(await listed(), ["paint it green"]);
  const before = [...calls];

  start();
  const steps = did("decisions");
  await until(() => behind("evidence") !== undefined);
  assert.equal(behind("sessions"), null); // what sessions did is judged too
  await stop();
  assert.deepEqual([calls, did("decisions")], [before, steps]);
});

test("messages are saved while a reading waits for its model", async (t) => {
  const { type, start, until, did, during } = await world(t);
  const { promise, resolve } = Promise.withResolvers<void>();
  during.call = async (what) => {
    if (what === "find") await promise;
  };
  await type("paint it green");
  await type("go on");
  start();
  await until(() => did("messages") === 2);
  await type("and the door");
  await until(() => did("messages") === 3);
  assert.equal(did("decisions"), 0);
  resolve();
  await until(() => did("decisions") === 4); // the second of them twice
});

test("ten refused questions pause only decisions until an hour passes or the feeder restarts", async (t) => {
  const { type, start, stop, until, did, during, said, move, events } = await world(t);
  for (let n = 0; n < 18; n++) await type(`paint the door ${n}`);
  let calls = 0;
  during.call = async (what) => {
    if (what === "find") {
      calls++;
      throw Object.assign(new Error("private"), { statusCode: 400 });
    }
  };
  const pauses = () =>
    said.filter((line) => line.startsWith("decisions: the model service refused"));
  start();
  await until(() =>
    events.some(
      (e) => e.kind === "dream_step" && e.step === "decisions" && Object.keys(e.failed).length > 0,
    ),
  );
  assert.equal(pauses().length, 1);
  assert.equal(calls, 10);
  move(3599999);
  await type("another door");
  await until(() => did("messages") === 19);
  await until(
    () => events.filter((e) => e.kind === "dream_step" && e.step === "evidence").length >= 2,
  );
  assert.equal(calls, 10);
  assert.equal(pauses().length, 1);
  move(1);
  await until(() => pauses().length === 2);
  assert.equal(calls, 20);
  await stop();
  start();
  await until(() => pauses().length === 3);
  assert.equal(calls, 30);
});

test("Activity explains a paused save once and closes it when saving resumes", async (t) => {
  const { type, start, until, did, during, move, events, said } = await world(t);
  for (let n = 0; n < 16; n++) await type(`paint the fence ${n}`);
  let calls = 0;
  during.call = async (what) => {
    if (what === "names") {
      calls++;
      throw Object.assign(new Error("private"), { statusCode: 422 });
    }
  };
  const outages = () =>
    outagesOf(
      events
        .filter((e) => e.kind === "dream_step")
        .map((e) =>
          Event.parse({
            ...e,
            v: 1,
            source: "feeder",
            tracked: true,
            at: new Date(START).toISOString(),
          }),
        ),
      "UTC",
    )("2031-04-01");
  start();
  await until(() =>
    events.some(
      (e) => e.kind === "dream_step" && e.step === "messages" && Object.keys(e.failed).length > 0,
    ),
  );
  assert.equal(calls, 10);
  const [issue] = outages();
  assert.ok(issue);
  assert.equal(issue.count, 1);
  assert.equal(issue.end, undefined);
  assert.deepEqual(explain(issue.where, issue.why), {
    sentence: "The memory could not read or save messages.",
    advice:
      "The model service refused the first ten questions. The feeder will try this step again in an hour or when it restarts.",
  });
  assert.equal(said.filter((line) => line.includes("Pausing")).length, 1);
  during.call = async () => {};
  move(3600000);
  await until(() => did("messages") === 16);
  assert.ok(outages()[0]?.end);
});

test("what fails is tried again after as long as it has been failing, and then less and less", async (t) => {
  const { type, start, until, did, during, move, timers, clock } = await world(t);
  during.call = async (what) => {
    if (what !== "find") return;
    move(1000); // each try takes a second
    throw new TypeError();
  };
  const waits = () =>
    timers.map(({ at }) => at - clock.now().getTime()).filter((ms) => ms < DAY / 4);
  await type("paint it green");
  start();
  await until(() => did("messages") === 1);
  const seen: number[] = [];
  for (const n of [1, 2]) {
    await until(() => waits().length === 1);
    seen.push(waits()[0] ?? 0);
    if (n === 2) during.call = async () => {};
    move(waits()[0] ?? 0);
  }
  // Three tries of a second in each run: 3, then 3 more after waiting 3.
  assert.deepEqual(seen, [3000, 9000]);
  await until(() => did("decisions") === 1);
});

test("a spent day stops the reading and is said once, and saving goes on until the next day", async (t) => {
  const { type, start, stop, until, did, said, move, behind } = await world(t);
  const limits = () => said.filter((line) => line.includes("spending limit")).length;
  await type("paint it green");
  // It is saved and looked at, and there is nothing left to write it with.
  const most = { mostUsd: 2 * USD };
  start(most);
  await until(() => limits() === 1);
  await type("and the door");
  await until(() => did("messages") === 2 && behind("messages") === 0);
  await stop();
  assert.equal(did("decisions"), 0);

  start(most);
  await until(() => limits() === 2); // by another feeder, which knows what was spent
  assert.equal(did("decisions"), 0);
  move(DAY);
  await until(() => did("decisions") > 0);
});

async function waitingDraw(t: TestContext) {
  const feeder = await world(t);
  const { settings, storage, move } = feeder;
  move(2 * DAY);
  const usage = new Usage(new LocalFolder(join(settings, "usage")), "feeder");
  const record = new MemoryRecord(storage, testRedactor());
  const decision = seed("oak", 1, { text: "Use green paint." })[1];
  assert.ok(decision?.kind === "decision");
  const { receivedAt: _, ...item } = decision;
  await record.add(item);
  await record.add({
    kind: "extract",
    id: "extract-oak",
    session: "bench",
    saidAt: day(2),
    until: day(2),
    decisions: ["oak"],
    messages: [],
    text: "Painted it green.",
  });
  await usage.add({
    kind: "told",
    at: day(1),
    session: "bench",
    on: "SessionStart",
    messages: [],
    characters: 1,
    left: 0,
    decisions: ["oak"],
    draws: [{ decision: "oak", eligible: true, chance: 0.5, holdBack: false, cost: "unjudged" }],
  });
  return { ...feeder, usage };
}

test("a malformed judging limit pauses only judging", async (t) => {
  const { settings, usage, type, start, until, stop, said, items } = await waitingDraw(t);
  await writeFile(join(settings, "judging-limit"), "oops");
  await type("paint it green", 2 * DAY);
  start({ usage });
  await until(() => said.some((line) => line.startsWith("decisions:")));
  await stop();
  assert.ok(said.some((line) => line.includes("judging-limit")));
  assert.deepEqual(unread(await items()), []);
  assert.deepEqual(
    (await usage.events()).events.filter((e) => e.kind === "assessment"),
    [],
  );
});

test("reading precedes judging and judging resumes at the next vote tomorrow", async (t) => {
  const { settings, usage, items, type, start, stop, move, until, calls, openModels, said } =
    await waitingDraw(t);
  await writeFile(join(settings, "judging-limit"), "0.25");
  const votes: string[] = [];
  const options: Partial<Options> = {
    usage,
    mostUsd: 20,
    openModels: async (spent) => {
      const models = await openModels(spent);
      return {
        ...models,
        async answer(model, ask) {
          if (!ask.prompt.includes('"subjects":')) return models.answer(model, ask);
          calls.push("judge");
          votes.push(model);
          spent(model, USD);
          return ask.schema.parse({
            answers: [
              {
                number: 1,
                answer: "by",
                changed: false,
                corrected: false,
                loss: false,
                quotes: [],
                validity: "holds",
              },
            ],
          });
        },
      };
    },
  };
  await type("paint it green", 2 * DAY);
  start(options);
  await until(() => said.some((line) => line.startsWith("sessions:")));
  assert.deepEqual(
    calls.filter((c) => c === "find" || c === "judge"),
    ["find", "judge"],
  );
  assert.deepEqual(votes, [JUDGES.one]);
  await stop();
  await type("and the door", 2 * DAY);
  start(options);
  await until(() => said.filter((line) => line.startsWith("decisions:")).length >= 2);
  await stop();
  const saved = await items();
  assert.equal(saved.filter((i) => i.kind === "message").length, 2);
  assert.deepEqual(unread(saved), []);
  assert.deepEqual(votes, [JUDGES.one]);
  start(options);
  move(DAY);
  await until(() => said.filter((line) => line.startsWith("sessions:")).length === 2);
  await stop();
  assert.deepEqual(votes, [JUDGES.one, JUDGES.other]);
  assert.deepEqual(
    assessments((await usage.events()).events).map((r) => r.answer),
    ["by"],
  );
});

test("the feeder resumes a half-read draw after other spending leaves room for one judge", async (t) => {
  const { settings, clock, move, start, stop, until, said, usage } = await waitingDraw(t);
  const spending = new DaySpending(settings, 2 * USD, clock.now);
  spending.add(USD);
  const calls: string[] = [];
  start({
    usage,
    mostUsd: 2 * USD,
    openModels: async (spent) =>
      ({
        answer: async (model, { schema }) => {
          const answer = schema.parse({
            answers: [
              {
                number: 1,
                answer: "by",
                changed: false,
                corrected: false,
                loss: false,
                quotes: [],
                validity: "holds",
              },
            ],
          });
          calls.push(model);
          spent(model, USD);
          return answer;
        },
      }) as Models,
  });
  await until(() => said.some((line) => line.includes("spending limit")));
  assert.deepEqual(calls, [JUDGES.one]);
  assert.ok(spending.isOver());
  move(DAY);
  await until(() => calls.length === 2);
  await stop();
  assert.deepEqual(calls, [JUDGES.one, JUDGES.other]);
  assert.deepEqual(
    assessments((await usage.events()).events).map((r) => r.answer),
    ["by"],
  );
});

test("a day's spending is known after the feeder was killed, and is that day's alone", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "spent-"));
  t.after(() => rm(folder, { recursive: true }));
  let now = new Date(START);
  const open = () => new DaySpending(folder, 1, () => now);
  open().add(0.6);
  assert.equal(open().isOver(), false);
  const spending = open();
  spending.add(0.4);
  assert.deepEqual([spending.isOver(), open().isOver()], [true, true]);
  now = new Date(START + DAY);
  assert.deepEqual([spending.isOver(), open().isOver()], [false, false]);
});

test("while it is off nothing is read but messages are saved, and after it all is", async (t) => {
  const { type, start, until, did, settings, during, calls } = await world(t);
  const [finding, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  during.call = async (what) => {
    if (what !== "find") return;
    finding.resolve();
    await answer.promise;
  };
  await type("paint it green");
  start();
  await finding.promise;
  await writeFile(join(settings, "off"), "");
  await type("go on");
  await until(() => did("messages") === 2);
  answer.reject(new TypeError());
  for (const n of [3, 4, 5]) {
    await type("and the door");
    await until(() => did("messages") === n);
  }
  // It had begun with one, which is not tried again.
  assert.deepEqual([calls.filter((what) => what === "find").length, did("decisions")], [1, 0]);
  during.call = async () => {};
  await rm(join(settings, "off"));
  await until(() => did("decisions") === 5);
});

test("a feeder that is stopped finishes and keeps what it has begun", async (t) => {
  const whole = await world(t);
  const other = await world(t);
  for (const { type } of [whole, other]) await type("paint it green");
  whole.start();
  await whole.until(() => whole.did("decisions") === 1);
  await whole.stop();

  for (const at of ["names", "find", "write"]) {
    other.during.call = async (what) => {
      if (what === at) other.abort();
    };
    other.start();
    await other.until(() => other.calls.includes(at));
    await other.stop();
  }
  other.during.call = async () => {};
  other.start();
  await other.until(() => other.behind("decisions") === 0 && other.did("decisions") === 1);
  assert.deepEqual(other.calls.sort(), whole.calls.sort());
});

test("capture continues without GitHub and joins a recovered name once", async (t) => {
  const { type, start, until, did, logs, move, items, stop, timers, said, events } = await world(t);
  const failures = [
    { code: "ENOENT" },
    { code: 4 },
    { code: "ENETUNREACH" },
    { stdout: '{"status":"429"}' },
  ];
  let failure: object | undefined;
  const nowCalled = async () => {
    if (failure) throw new SetupError("No repository answer", { cause: failure });
    return { address: "robin/shed", id: "1" };
  };
  const pull = { type: "pr-link", prRepository: "robin/hut", sessionId: "a" };
  await writeFile(join(logs, "a.jsonl"), JSON.stringify(pull) + "\n");
  for (const [i, error] of failures.entries()) {
    failure = error;
    await type("step " + i);
    if (!i) start({ nowCalled });
    await until(() => did("messages") === i + 1 || timers.length === 2);
    assert.equal(did("messages"), i + 1);
  }
  failure = undefined;
  await type("go on");
  await until(() => did("messages") === 5);
  failure = failures[0];
  move(DAY);
  await type("go further");
  await until(() => did("messages") === 6);
  await stop();
  const messages = (await items())
    .filter((item) => item.kind === "message")
    .sort((a, b) => a.saidAt.localeCompare(b.saidAt));
  assert.ok(said.includes("github_names: No repository answer"));
  assert.ok(events.some((e) => e.kind === "failure" && e.where === "github_names"));
  assert.ok(events.some((e) => e.kind === "health" && e.completed === "github_names"));
  const renamed = [{ was: "hut", now: "shed" }];
  assert.deepEqual(
    messages.map(({ text, worked, renamed }) => [text, worked, renamed]),
    [
      ...failures.map((_, i) => ["step " + i, ["hut"], undefined]),
      ["go on", ["shed"], renamed],
      ["go further", ["shed"], renamed],
    ],
  );
});

test("a feeder that is stopped does not try again what fails", async (t) => {
  const { type, start, stop, until, calls, during, abort } = await world(t);
  await type("paint it green");
  let failing = "names";
  during.call = async (what) => {
    if (what !== failing) return;
    abort();
    throw new TypeError();
  };
  for (const [at, times] of [
    ["names", 1],
    ["find", 1],
  ] as const) {
    failing = at;
    start();
    await until(() => calls.includes(at));
    const before = calls.filter((what) => what === at).length;
    await stop();
    assert.ok(before >= 1 && calls.filter((what) => what === at).length === times, at);
    calls.length = 0;
  }
});

test("what was typed is read before the other steps go on", async (t) => {
  const { type, start, until, did, during, calls, move, behind } = await world(t);
  const [watching, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  during.call = async (what) => {
    if (what !== "watch") return;
    watching.resolve();
    await answer.promise;
  };
  await type("wait until it is dry");
  await type("go on");
  await type("hello", DAY);
  move(2 * DAY);
  start();
  await watching.promise; // the first of two days that it looks at
  const before = calls.length;
  await type("paint it green", 2 * DAY);
  await until(() => did("messages") === 4);
  answer.resolve();
  await until(() => calls.filter((what) => what === "watch").length === 2);
  const later = calls.slice(before);
  assert.ok(later.indexOf("write") >= 0 && later.indexOf("write") < later.indexOf("watch"));
  await until(() => behind("decisions") === 0); // what has nothing after it yet is not unread
});

test("changed settings are read at once", async (t) => {
  const { type, start, until, did, settings } = await world(t);
  let opened = 0;
  await type("paint it green");
  const openRecord = (_: Models) => {
    const isRight = ++opened > 1;
    const names = async () => {
      if (!isRight) throw new Error();
      return [];
    };
    return new MemoryRecord(new LocalFolder(join(settings, "../record")), testRedactor({ names }));
  };
  start({ openRecord });
  await until(() => opened === 1);
  await writeFile(join(settings, "ai-gateway-key"), "x");
  await until(() => did("messages") === 1);
});

test("a second feeder of one record is told so, until the first has ended", async (t) => {
  const record = await mkdtemp(join(tmpdir(), "record-"));
  t.after(() => rm(record, { recursive: true }));
  const first = onlyFeeder(record);
  assert.equal(onlyFeeder(record), undefined);
  first?.release();
  const next = onlyFeeder(record);
  assert.ok(next);
  next.release();
});

test("Claude project sources default to the configured projects folder", async (t) => {
  const { logs, type, start, until, did, items } = await world(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  });
  process.env.CLAUDE_CONFIG_DIR = logs;
  const projects = join(logs, "projects");
  const remote = join(projects, "gate", "b", "remote-control");
  await mkdir(remote, { recursive: true });
  await mkdir(join(projects, "shed"));
  await type("paint it green");
  await rename(join(logs, "a.jsonl"), join(projects, "shed", "a.jsonl"));
  await type("go on");
  await rename(join(logs, "a.jsonl"), join(remote, "b.jsonl"));
  await type("outside the projects");
  start({ folders: [] });
  await until(() => did("messages") === 2);
  assert.deepEqual(
    (await items()).flatMap((one) => (one.kind === "message" ? [one.text] : [])).sort(),
    ["go on", "paint it green"],
  );
});

test("a new project while feeding is read on arrival and on growth", async (t) => {
  const { logs, type, start, until, did, items } = await world(t);
  const parent = join(logs, "projects");
  await mkdir(join(parent, "first"), { recursive: true });
  await type("paint it green");
  await rename(join(logs, "a.jsonl"), join(parent, "first", "a.jsonl"));
  start({ folders: [parent] });
  await until(() => did("messages") === 1);
  await type("go on");
  const next = join(parent, "next");
  await mkdir(join(logs, "staging"));
  await rename(join(logs, "a.jsonl"), join(logs, "staging", "a.jsonl"));
  await rename(join(logs, "staging"), next);
  await until(() => did("messages") === 2);
  await type("and the door");
  await appendFile(join(next, "a.jsonl"), await readFile(join(logs, "a.jsonl")));
  await until(() => did("messages") === 3);
  assert.deepEqual(
    (await items()).flatMap((one) => (one.kind === "message" ? [one.text] : [])).sort(),
    ["and the door", "go on", "paint it green"],
  );
});

test("unavailable log folders are reported once and only stop an empty feed", async (t) => {
  const { logs, settings, type, start, stop, until, did, said } = await world(t);
  const bad = ["empty", "missing", "closed"].map((name) => join(settings, name));
  const closed = join(settings, "closed");
  await mkdir(join(settings, "empty"));
  await mkdir(closed);
  await writeFile(join(closed, "hidden.jsonl"), "");
  await chmod(closed, 0o400);

  start({ folders: bad });
  await assert.rejects(stop(), /No session log is in/);
  await type("paint it green");
  start({ folders: [...bad, logs] });
  await until(() => did("messages") === 1);
  await type("go on");
  await until(() => did("messages") === 2);
  await stop();
  await chmod(closed, 0o700);
  assert.deepEqual(
    said.filter((line) => line.includes("No session log")),
    bad.map((folder) => `No session log is in ${folder}. Skipping it.`),
  );
});

test("Claude project sources follow a linked session log in a direct project", async (t) => {
  const { logs, settings, type, start, until, did, items } = await world(t);
  await type("paint it green");
  const project = join(settings, "shed");
  await mkdir(project);
  await symlink(join(logs, "a.jsonl"), join(project, "a.jsonl"));
  start({ folders: [project] });
  await until(() => did("messages") === 1);
  await type("go on");
  await until(() => did("messages") === 2);
  assert.deepEqual(
    (await items()).flatMap((one) => (one.kind === "message" ? [one.text] : [])).sort(),
    ["go on", "paint it green"],
  );
});

for (const link of ["project", "remote-control"]) {
  test(`Claude project sources follow a linked ${link} directory on startup and growth`, async (t) => {
    const { logs, settings, type, start, until, did } = await world(t);
    const parent = join(settings, "projects");
    const folder = link === "project" ? parent : join(parent, "shed", "a");
    await mkdir(folder, { recursive: true });
    await symlink(logs, join(folder, link));
    await type("paint it green");
    start({ folders: [parent] });
    await until(() => did("messages") === 1);
    await type("go on");
    await until(() => did("messages") === 2);
  });
}

test("unavailable log folders below a parent are reported once each", async (t) => {
  const { logs, settings, type, start, stop, until, did, said } = await world(t);
  const parent = join(settings, "projects");
  const modes = [0, 0o300, 0o400];
  const closed = modes.map((mode) => join(parent, String(mode)));
  await mkdir(join(parent, "shed"), { recursive: true });
  await type("paint it green");
  await rename(join(logs, "a.jsonl"), join(parent, "shed", "a.jsonl"));
  for (const [index, path] of closed.entries()) {
    await mkdir(path);
    await writeFile(join(path, "hidden.jsonl"), "");
    await chmod(path, modes[index] as number);
  }
  try {
    start({ folders: [parent] });
    await until(() => did("messages") === 1);
    await stop();
    assert.deepEqual(
      said.filter((line) => line.includes("No session log")).sort(),
      closed.map((path) => `No session log is in ${path}. Skipping it.`).sort(),
    );
  } finally {
    for (const path of closed) await chmod(path, 0o700);
  }
});

test("a new project while feeding arrives under an initially missing account", async (t) => {
  const { logs, settings, type, start, until, did } = await world(t);
  const first = join(settings, "first");
  const second = join(settings, "second", "projects");
  await mkdir(first);
  await type("paint it green");
  await rename(join(logs, "a.jsonl"), join(first, "a.jsonl"));
  start({ folders: [first, second] });
  await until(() => did("messages") === 1);
  await type("go on");
  await mkdir(second, { recursive: true });
  const path = join(second, "shed", "a.jsonl");
  await rename(logs, join(second, "shed"));
  await until(() => did("messages") === 2);
  await mkdir(logs);
  await type("and the door");
  await appendFile(path, await readFile(join(logs, "a.jsonl")));
  await until(() => did("messages") === 3);
});

test("a watch hears of logs that grow, also of a session that is new and from another device", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "watch-"));
  let [wanted, heard] = ["", Promise.withResolvers<void>()];
  const end = watchLogs(
    [folder],
    (path) => {
      if (path === wanted) heard.resolve();
    },
    heard.reject,
  );
  t.after(async () => {
    end();
    await rm(folder, { recursive: true });
  });
  const grow = async (path: string) => {
    [wanted, heard] = [path, Promise.withResolvers<void>()];
    await appendFile(path, "{}\n");
    await heard.promise;
  };
  await grow(join(folder, "a.jsonl"));
  const remote = join(folder, "b", "remote-control");
  await mkdir(remote, { recursive: true });
  for (const _ of ["new", "grown"]) await grow(join(remote, "b.jsonl"));
});

test("an existing record subscribes to searches after claiming a new server", async (t) => {
  const { start, storage, until, events } = await world(t);
  const owner = await new MemoryRecord(storage, testRedactor()).syncId(true);
  assert.ok(owner);
  let claimed = "unclaimed";
  const subscriptions: (string | undefined)[] = [];
  start({
    server: {
      async open(id) {
        subscriptions.push(id);
        return new FakeSocket().asWebSocket();
      },
      ask: async () => async (path, init) => {
        if (path === "/v1/files/record-id" && init?.body) {
          claimed = init.body;
          return new Response(claimed);
        }
        if (path === "/v1/files/record-id") return new Response(claimed);
        if (path.startsWith("/v1/items")) return Response.json([]);
        return Response.json({}, { headers: { "GroveMemory-Record": claimed } });
      },
    },
  });
  await until(() => events.some((e) => e.kind === "health" && e.completed === "server"));
  assert.equal(claimed, owner);
  assert.deepEqual(subscriptions, [undefined, owner]);
});

test("a refused feeder disconnects and stops without retrying", async (t) => {
  const { start, until, timers, said, server, withServer } = await world(t);
  const requests: string[] = [];
  const running = start({
    ...withServer,
    server: {
      open: async () => server.line.asWebSocket(),
      ask: async () => async (path) => {
        requests.push(path);
        return Response.json({}, { headers: { "GroveMemory-Record": "another" } });
      },
    },
  });
  await until(() => said.some((line) => line.includes("server belongs to another computer")));
  assert.equal(server.line.isClosed, true);
  await running;
  assert.deepEqual(requests, ["/v1/files"]);
  assert.equal(timers.length, 0);
  assert.ok(said.some((line) => line.includes("separate server")));
});

test("a server that is down holds up neither saving nor reading, and gets all but spending once it answers", async (t) => {
  const { type, start, until, did, items, server, withServer, timers, move, events } =
    await world(t);
  server.isDown = true;
  await type("paint it green");
  await type("go on");
  start(withServer);
  await until(() => did("messages") === 2 && did("decisions") >= 2);
  await until(() => timers.length === 3); // the next day, the next try and the next connection
  assert.equal(server.sent.size, 0);
  const failures = events.flatMap((one) =>
    one.kind === "failure" ? [`${one.where} ${one.why}`] : [],
  );
  assert.deepEqual(new Set(failures), new Set(["server TypeError", "server NoConnection"]));
  server.isDown = false;
  move(0);
  const local = await items();
  const shared = local.filter(({ kind }) => kind !== "spending");
  await until(() => shared.every(({ id }) => server.sent.has(`items/${id}`)));
  await until(() => events.some((one) => one.kind === "health" && one.completed === "server"));
  const spending = local.filter(({ kind }) => kind === "spending");
  assert.ok(spending.length > 0);
  for (const { id } of spending) assert.ok(!server.sent.has(`items/${id}`));
});

test("what any program adds to the record, and the switch, is sent without a wait", async (t) => {
  const { start, until, storage, server, withServer, settings } = await world(t);
  start(withServer);
  await until(() => server.sent.has("files/control/keep.txt"));
  const time = new Date(START).toISOString();
  await new MemoryRecord(storage, testRedactor()).add({
    ...{ id: "copy", kind: "copy", text: "", session: "b", of: "a", until: time, saidAt: time },
  });
  await until(() => server.sent.has("items/copy"));
  await writeFile(join(settings, "off"), "");
  await until(() => server.sent.has("files/control/off"));
});

test("what was said to the server starts a reading", async (t) => {
  const { start, until, server, withServer, events, timers } = await world(t);
  start(withServer);
  await until(() => server.compared === 1 && timers.length === 2);
  const time = new Date(START).toISOString();
  server.said.push({
    ...{ id: "tap", kind: "correction", text: "", saidAt: time, receivedAt: time },
    ...{ of: "door", says: "outdated", from: "page", sampled: false },
  });
  server.sent.clear();
  server.line.say("changed");
  // Each reading ends by saying how much the record has.
  await until(() => events.some((one) => one.kind === "health" && one.behind && one.items === 1));
  await until(() => server.sent.has("files/daily/2031-04-01.json"));
});

test("on a new day all is compared, also when the server is down then", async (t) => {
  const { start, until, server, withServer, move, timers, type } = await world(t);
  let hasLooked = false;
  server.during = async (path) => void (hasLooked ||= path.startsWith("/v1/files?"));
  start(withServer);
  await until(() => hasLooked && timers.length === 2); // the first round is over
  server.isDown = true;
  move(DAY);
  await until(() => server.refused > 0);
  server.isDown = false;
  await type("paint it green"); // which is followed by a sync round
  await until(() => server.compared === 2);
});

test("the day's numbers on the server are those of now, also while a reading waits", async (t) => {
  const { type, start, until, server, withServer, during, calls } = await world(t);
  const { promise, resolve } = Promise.withResolvers<void>();
  during.call = async (what) => {
    if (what === "find") await promise;
  };
  await type("paint it green");
  await type("go on");
  start(withServer);
  await until(() => calls.includes("find"));
  await type("and the door");
  const typed = () =>
    JSON.parse(server.sent.get("files/daily/2031-04-01.json") ?? "{}").repeated?.of;
  await until(() => typed() === 3);
  resolve();
});

test("a word from the server is acted on before the rest is sent", async (t) => {
  const { start, until, server, withServer, storage, timers } = await world(t);
  const record = new MemoryRecord(storage, testRedactor());
  const time = new Date(START).toISOString();
  for (const id of ["c1", "c2", "c3"])
    await record.add({
      ...{ id, kind: "copy", text: "", session: id, of: "a", until: time, saidAt: time },
    });
  const seen: string[] = [];
  server.during = async (path) => {
    seen.push(path.replace(/\?.*/, "?"));
    if (path === "/v1/items/c1") server.line.say("changed");
  };
  start(withServer);
  await until(() => server.sent.has("items/c3") && timers.length === 2);
  const [first, next] = ["/v1/items/c1", "/v1/items/c2"].map((path) => seen.indexOf(path));
  assert.ok(seen.slice(first, next).includes("/v1/files?"));
});

test("an erased message is not taken from its log again, and waits for nothing", async (t) => {
  const { type, start, stop, until, did, behind, items, storage, events } = await world(t);
  await type("paint it green");
  start();
  await until(() => did("messages") === 1);
  await stop();
  const [message] = (await items()).filter(({ kind }) => kind === "message");
  // A stop left all but the first step.
  await storage.create(`erased/${message?.id}`, "");
  events.length = 0;
  await type("go on");
  start();
  await until(() => did("messages") === 1 && behind("messages") === 0);
  await stop();
  const texts = (await items()).flatMap((one) => (one.kind === "message" ? [one.text] : []));
  assert.deepEqual(texts, ["go on"]);
});

test("only what is said from a time on is taken, also after a restart, until the time is moved back", async (t) => {
  const { logs, type, start, stop, until, did, behind, items, calls, server, withServer } =
    await world(t);
  const messages = async () =>
    (await items()).flatMap((one) => (one.kind === "message" ? [one.text] : []));
  const since = new Date(START + 2 * 60_000).toISOString();
  await type("paint it green");
  start({ since, ...withServer });
  await until(() => behind("messages") === 0 && behind("decisions") === 0);
  assert.deepEqual([await messages(), calls], [[], []]);
  await type("go on"); // said at that very time
  await until(() => did("messages") === 1 && server.sent.size > 0);
  await stop();

  const copied = (await readFile(join(logs, "a.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => ({ ...JSON.parse(line), sessionId: "b", forkedFrom: { sessionId: "a" } }));
  await writeFile(
    join(logs, "b.jsonl"),
    `${copied.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  await type("and the door");
  start({ since, ...withServer });
  await until(() => did("messages") === 2 && behind("messages") === 0);
  await stop();
  assert.deepEqual((await messages()).sort(), ["and the door", "go on"]);
  assert.ok(![...server.sent.values()].some((body) => body.includes("paint it green")));

  start({ since: new Date(START).toISOString() });
  await until(() => did("messages") === 3);
  await stop();
  assert.deepEqual((await messages()).sort(), ["and the door", "go on", "paint it green"]);
});

test("after a restart the feeder sends the end of a server outage without waiting for more work", {
  timeout: 10000,
}, async (t) => {
  const { settings, server, withServer, start, until, clock } = await world(t);
  const usage = new Usage(new LocalFolder(join(settings, "usage")), "feeder");
  const at = new Date(Date.now() - 60000).toISOString();
  await usage.add({ kind: "failure", at, where: "server", why: "NoAnswer" });
  start({ ...withServer, usage, clock: { ...clock, now: () => new Date() } });
  await until(() =>
    [...server.sent].some(([path, body]) => {
      if (!path.startsWith("files/daily/")) return false;
      const day: import("../src/daily.ts").Daily = JSON.parse(body);
      return (
        day.health.outages?.some(
          (one) => one.where === "server" && one.start === at && !!one.end && one.end > at,
        ) ?? false
      );
    }),
  );
});

test("saving messages cannot complete a reading while the reader is off", async (t) => {
  const { settings, type, start, until, events } = await world(t);
  await writeFile(join(settings, "off"), "");
  await type("paint it green");
  start();
  await until(() => events.some((one) => one.kind === "health" && one.completed === "messages"));
  assert.deepEqual(
    events.flatMap((one) => (one.kind === "health" && one.completed ? [one.completed] : [])),
    ["saving", "messages"],
  );
});

test("incremental sync keeps differences and skipped refusals unresolved", async (t) => {
  const { settings, storage } = await world(t);
  const record = new MemoryRecord(storage, testRedactor());
  const time = new Date(START).toISOString();
  const copy = {
    id: "copy",
    kind: "copy",
    text: "",
    session: "b",
    of: "a",
    until: time,
    saidAt: time,
  } as const;
  const summary = summaryOf({ ...copy, receivedAt: time });
  const sync = new Sync();
  const stop = new AbortController().signal;
  let refuse = false;
  let tries = 0;
  const server = openServer(
    settings,
    { GROVEMEMORY_SERVER: "https://memory.example", GROVEMEMORY_SERVER_KEY: "example" },
    async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/files")
        return Response.json({ "control/keep.txt": "d41d8cd98f00b204e9800998ecf8427e" });
      if (path === "/v1/items") return Response.json([summary]);
      if (path === "/v1/items/next") tries++;
      return new Response(null, { status: refuse ? 422 : 200 });
    },
  );
  assert.ok(server);
  const ask = await server.ask(stop);
  const failures: string[] = [];
  const run = (all = false) =>
    sync.run({
      ask,
      record,
      settings,
      now: new Date(),
      receive: true,
      all,
      stop,
      isAsked: () => false,
      note: async () => {},
      fail: async (error) => {
        failures.push((error as Error).name);
      },
    });
  await run(true);
  await run();
  assert.deepEqual(failures, ["Different"]);
  assert.equal(sync.unresolved, true);
  await record.add(copy);
  await run(true);
  assert.equal(sync.unresolved, false);
  await record.add({ ...copy, id: "next" });
  refuse = true;
  await run();
  await run();
  assert.deepEqual(failures, ["Different", "ServerError"]);
  assert.equal(tries, 1);
  assert.equal(sync.unresolved, true);
  refuse = false;
  await run(true);
  assert.equal(sync.unresolved, false);
});

async function checkNetworkFailure(
  t: TestContext,
  address: string,
  request: string,
  code?: string,
  send = globalThis.fetch,
  path = "/v1/files",
  method?: string,
) {
  const { start, stop, until, said, settings } = await world(t);
  const usage = new Usage(new LocalFolder(join(settings, "usage")), "feeder");
  const server = openServer(
    settings,
    {
      GROVEMEMORY_SERVER: address,
      GROVEMEMORY_SERVER_KEY: "example",
    },
    send,
  );
  assert.ok(server);
  start({
    usage,
    server: {
      open: async () => new FakeSocket().asWebSocket(),
      async ask(signal) {
        const ask = await server.ask(signal);
        if (path === "/v1/files") return ask;
        return () => ask(path, method ? { method } : undefined);
      },
    },
  });
  await until(() => said.some((line) => line.startsWith("server:")));
  await stop();
  assert.deepEqual(
    said.filter((line) => line.startsWith("server:")),
    [["server: NoAnswer", code, request].filter(Boolean).join(", ")],
  );
  const { events, damaged } = await usage.events();
  assert.deepEqual(damaged, []);
  const failures = events.filter((event) => event.kind === "failure");
  assert.deepEqual(failures, [
    {
      at: failures[0]?.at,
      v: 1,
      tracked: true,
      source: "feeder",
      kind: "failure",
      where: "server",
      why: "NoAnswer",
      request,
      ...(code && { code }),
    },
  ]);
}

test("network failure keeps only the code and request on a dropped or refused connection", async (t) => {
  const server = createServer((req) => req.socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  const address = `http://127.0.0.1:${bound.port}`;
  try {
    await checkNetworkFailure(
      t,
      address,
      "writeItem",
      "UND_ERR_SOCKET",
      fetch,
      "/v1/items/private-id",
      "PUT",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await checkNetworkFailure(t, address, "readFiles", "ECONNREFUSED");
});

test("network failure on a name that cannot resolve", async (t) => {
  // A DNS label longer than 63 bytes cannot be sent to a nameserver.
  await checkNetworkFailure(
    t,
    `https://${"a".repeat(64)}.invalid`,
    "readItems",
    "ENOTFOUND",
    (url) =>
      new Promise<Response>((_, reject) => {
        const socket = createConnection({ host: new URL(String(url)).hostname, port: 443 });
        socket.once("error", reject);
        socket.once("connect", () => socket.destroy(new Error("Unexpected connection")));
      }),
    "/v1/items?since=private",
  );
});

test("network failure without a code when a request never answers", async (t) => {
  const ending = new AbortController();
  const server = createServer(() => ending.abort());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  try {
    await checkNetworkFailure(
      t,
      `http://127.0.0.1:${bound.port}`,
      "writeFile",
      undefined,
      (url, init) => fetch(url, { ...init, signal: ending.signal }),
      "/v1/files/private",
      "DELETE",
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("network failure uses the first address and ignores unsafe codes", async (t) => {
  for (const code of ["UND_ERR_CONNECT_TIMEOUT", "EAI_AGAIN", "/private/id"]) {
    const first = Object.assign(new Error("private address"), { code });
    const next = Object.assign(new Error("private address"), { code: "ECONNREFUSED" });
    await checkNetworkFailure(
      t,
      "http://localhost",
      "readFiles",
      code.startsWith("/") ? undefined : code,
      async () => {
        throw new TypeError("private message", { cause: new AggregateError([first, next]) });
      },
    );
  }
});

test("the feeder skips the switched-off interval even when importing the entire log", async (t) => {
  const { type, start, until, did, settings, items, stop } = await world(t);
  const local = await switches(settings);
  await type("paint the door green");
  await local.apply([{ id: "a", on: false, revision: "one" }], START + 90000);
  await type("ignore the shed");
  await local.apply([{ id: "a", on: true, revision: "two" }], START + 150000);
  await type("keep the hinge");
  start();
  await until(() => did("messages") >= 2);
  await stop();
  assert.deepEqual(
    (await items()).flatMap((one) => (one.kind === "message" ? [one.text] : [])).sort(),
    ["keep the hinge", "paint the door green"],
  );
});

test("stray files leave decisions intact and skipped ids appear once in health", async (t) => {
  const { storage, type, start, until, did, events, said, items, stop } = await world(t);
  await strays(storage);
  await storage.create("items/2031-06-01/future.md", "---\nversion: 2\n---\n\nprivate fragment");
  await type("paint it green");
  start();
  await until(() => did("decisions") === 1);
  await stop();
  assert.deepEqual(
    [...standings(await items()).values()].filter(isListed).map(({ decision }) => decision.text),
    ["paint it green"],
  );
  assert.deepEqual(
    events.flatMap((event) => (event.kind === "health" && event.skipped ? [event.skipped] : [])),
    [
      { id: "empty", why: "unreadable" },
      { id: "future", why: "newer" },
    ],
  );
  assert.deepEqual(
    said.filter((line) => line.startsWith("Item ")),
    ["Item empty is unreadable.", "Item future is newer. Restart or update the feeder."],
  );
  assert.deepEqual(
    events.flatMap((event) =>
      event.kind === "health" && event.strays !== undefined ? [event.strays] : [],
    ),
    [3],
  );
  assert.doesNotMatch(
    JSON.stringify([events, said]),
    /private fragment|private stray text|memo\.md|conflicted copy|DS_Store/,
  );
});

test("a server cannot substitute events or a different id for a listed note", async (t) => {
  const { settings, storage } = await world(t);
  const record = new MemoryRecord(storage, testRedactor());
  const time = new Date(START).toISOString();
  const note = {
    id: "listed",
    kind: "note",
    basis: "relayed",
    text: "A note",
    session: "a",
    saidAt: time,
    receivedAt: time,
  } as const;
  for (const item of [
    { ...note, id: "other" },
    {
      id: "listed",
      kind: "events",
      project: "shed",
      address: "robin/shed",
      events: [],
      text: "",
      saidAt: time,
      receivedAt: time,
    },
  ] satisfies Item[]) {
    const errors: unknown[] = [];
    const result = await new Sync().run({
      ask: async (path) =>
        path === "/v1/items"
          ? Response.json([summaryOf(note)])
          : path === "/v1/items/listed"
            ? new Response(toMarkdown(item))
            : Response.json({}),
      record,
      settings,
      now: new Date(START),
      receive: true,
      all: true,
      stop: new AbortController().signal,
      isAsked: () => false,
      note: async () => {},
      fail: async (error) => {
        errors.push(error);
      },
    });
    assert.deepEqual(errors, [new SkippedItem("listed", "unreadable")]);
    assert.equal(result.hasFailed, true);
    assert.deepEqual(await record.items(), []);
  }
});

for (const skipped of [true, false]) {
  test(
    skipped
      ? "a skipped item still allows search subscription"
      : "a spent day still saves live search frames",
    async (t) => {
      const { start, storage, settings, clock } = await world(t);
      const owner = await new MemoryRecord(storage, testRedactor()).syncId(true);
      assert.ok(owner);
      const searches = new LocalFolder(join(settings, "../usage"));
      if (!skipped) new DaySpending(settings, USD, clock.now).add(USD);
      let socket: FakeSocket | undefined;
      start({
        mostUsd: skipped ? undefined : USD,
        server: {
          async open(id) {
            const line = new FakeSocket();
            if (id === owner) socket = line;
            return line.asWebSocket();
          },
          ask: async () => async (path) =>
            path.startsWith("/v1/items")
              ? Response.json({
                  items: [],
                  skipped: skipped ? [{ id: "m-broken", why: "unreadable" }] : [],
                })
              : Response.json({}, { headers: { "GroveMemory-Record": owner } }),
        },
      });
      await t.waitFor(() => assert.ok(socket), { timeout: 20_000 });
      const search = crypto.randomUUID();
      socket!.say(
        JSON.stringify({
          search,
          at: clock.now().toISOString(),
          words: "hinges, secret: Quince7orchard",
        }),
      );
      await t.waitFor(
        async () =>
          assert.match(
            (await searches.read("searches/" + search)) ?? "",
            /^hinges, secret: \[secret:\w+\]$/,
          ),
        { timeout: 20_000 },
      );
    },
  );
}

test("script count covers the initial scan and growth without saving their messages", async (t) => {
  const { settings, type, start, until, did, stop, items, said } = await world(t);
  const opening = "Check the orchard gates.";
  await writeFile(join(settings, "not-mine"), opening);
  await type(`  ${opening} First.`);
  await type(opening);
  start();
  await until(() => said.includes("written by a script: 2"));
  await type(`${opening} Again.`);
  await type("paint it green");
  await until(() => did("decisions") === 1 && said.includes("written by a script: 1"));
  await stop();
  assert.deepEqual(
    said.filter((line) => line.includes("written by a script")),
    ["written by a script: 2", "written by a script: 1"],
  );
  assert.deepEqual(
    (await items()).filter((one) => one.kind === "message").map(({ text }) => text),
    ["paint it green"],
  );
});

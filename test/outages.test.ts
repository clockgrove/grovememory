import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizer, type Daily } from "../src/daily.ts";
import { createPageData } from "../src/page-data.ts";
import { madeUp } from "../src/page-made-up.ts";
import { Event, type NewEvent } from "../src/usage.ts";

const now = new Date("2031-04-03T01:00:00.000Z");
const at = (minute: number) =>
  new Date(Date.parse("2031-04-02T23:58:00Z") + minute * 60000).toISOString();
const fail = (where: string, why: string): NewEvent => ({
  kind: "failure",
  tracked: true,
  where,
  why,
});
const server = fail("server", "NoAnswer");
const success: NewEvent = { kind: "health", completed: "server" };
function summaries(...attempts: NewEvent[]) {
  const events = attempts.map((event, i) =>
    Event.parse({ source: "feeder", v: 1, at: at(i), ...event }),
  );
  const sum = summarizer({ events, damaged: [] }, [], "UTC");
  return ["2031-04-02", "2031-04-03"].map((day) => sum(day, now.toISOString()));
}
async function page(days: Daily[], time = now) {
  return createPageData({
    ...(await madeUp("none", now, "UTC")),
    now: () => time,
    days: async () => days,
  });
}
const errors = async (...attempts: NewEvent[]) =>
  (await (await page(summaries(...attempts))).activity({ range: "2d", show: "errors" })).rows;

test("outages span midnight and unrelated successes, and split on success", async () => {
  const days = summaries(
    server,
    fail("server", "NoConnection"),
    { kind: "health", completed: "reading" },
    server,
    success,
    server,
  );
  const rows = (await (await page(days)).activity({ range: "2d", show: "errors" })).rows;
  assert.deepEqual(
    rows.map(({ at, failure }) => [at, failure?.end, failure?.count]),
    [
      [at(5), undefined, 1],
      [at(0), at(4), 3],
    ],
  );
  assert.deepEqual(
    days[0]?.health.failures.map((one) => one.count),
    [1, 1],
  );
});

test("overview keeps ongoing outages above recent activity and omits recovered ones", async () => {
  const data = await page(
    summaries(
      server,
      success,
      fail("dream", "SetupError, status 402"),
      ...Array.from({ length: 6 }, () => fail("server", "NoConnection")),
    ),
  );
  const overview = await data.overview({ range: "2d" });
  assert.equal(overview.errors, 2);
  assert.deepEqual(
    overview.ongoing.map((row) => row.at),
    [at(3), at(2)],
  );
  assert.equal(overview.activity.rows.length, 0);
  assert.deepEqual(
    (await data.activity({ range: "2d", show: "errors" })).rows.map((row) => row.level),
    ["bad", "bad", "ok"],
  );
});

test("sentences describe the work without exposing code names", async () => {
  const rows = await errors(
    server,
    fail("hook", "TypeError"),
    fail("search_memory", "Error"),
    fail("dream", "SetupError"),
    fail("unknown", "PrivateValue"),
  );
  assert.deepEqual(
    rows.map((row) => row.failure?.sentence),
    [
      "The memory could not finish a task.",
      "The memory could not use the models with the current settings.",
      "The server could not search the memory.",
      "The memory could not update the session.",
      "This computer could not reach the server.",
    ],
  );
});

test("advice distinguishes a temporary problem, a key and credit", async () => {
  const rows = await errors(
    server,
    fail("dream", "SetupError, status 401"),
    fail("decisions", "SetupError, status 402"),
  );
  assert.deepEqual(
    rows.map((row) => row.failure?.advice),
    [
      "Add credit to the provider account.",
      "Check the model provider’s key.",
      "It usually clears on its own.",
    ],
  );
});

test("legacy daily counts still appear with no invented time or recovery", async () => {
  const [day] = summaries(server);
  assert.ok(day);
  delete day.health.outages;
  const data = await page([day]);
  const { rows } = await data.activity({ range: "2d", show: "errors" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.wholeDay, true);
  assert.equal(rows[0]?.failure?.sentence, "This computer could not reach the server.");
  assert.equal((await data.overview({ range: "2d" })).errors, 0);
});

test("recovery requires matching successful charges, steps and tools", async () => {
  const charge = { kind: "hook_charge", call: "one", model: "one", usd: 1 } as const;
  const step: NewEvent = {
    kind: "dream_step",
    tracked: true,
    run: "run-one",
    step: "decisions",
    models: [],
    seconds: 1,
    did: 0,
    failed: {},
  };
  const served: NewEvent = {
    kind: "served",
    decisions: [],
    others: [],
    ms: 1,
    characters: 1,
    tool: "what_holds",
  };
  const rows = await errors(
    fail("hook_spending", "Error"),
    { ...charge, saved: false },
    fail("hook_spending", "Error"),
    { ...charge, saved: true },
    { ...step, failed: { TimeoutError: 2 } },
    step,
    { ...step, did: 1 },
    fail("what_holds", "TypeError"),
    { ...served, tool: "what_changed" },
    served,
  );
  assert.deepEqual(
    rows.map((row) => [row.at, row.failure?.count, row.failure?.end]),
    [
      [at(7), 1, at(9)],
      [at(4), 2, at(6)],
      [at(0), 2, at(3)],
    ],
  );
});

test("a short range still shows an ongoing problem when no new summary arrived", async () => {
  const data = await page(summaries(server, success, server), new Date("2031-04-09T12:00:00Z"));
  const rows = (await data.activity({ range: "2d", show: "errors" })).rows;
  assert.deepEqual(
    rows.map((row) => row.at),
    [at(2)],
  );
  assert.equal((await data.overview({ range: "2d" })).errors, 1);
});

test("sync explains provider refusals separately from server refusals", async () => {
  const advice = async (why: string) =>
    (await errors({ kind: "failure", where: "server", why }))[0]?.failure?.advice;
  assert.equal(await advice("SetupError, status 402"), "Add credit to the provider account.");
  assert.equal(await advice("SetupError, status 401"), "Check the model provider’s key.");
  assert.equal(await advice("ServerError, status 401"), "Check the server key.");
  assert.equal(await advice("KeyAndCreditRefused"), "Check the keys and add credit.");
  assert.equal(
    (await errors({ kind: "failure", where: "server", why: "NoUsableAnswer" }))[0]?.failure
      ?.sentence,
    "The models gave no usable answer.",
  );
});

test("message setup failures explain GitHub access and temporary limits", async () => {
  const [row] = await errors({ kind: "failure", where: "messages", why: "SetupError" });
  assert.equal(
    row?.failure?.advice,
    "Check the connection and GitHub login. A temporary limit clears on its own.",
  );
});

test("rebuilding old events keeps recovery unknown even alongside new attempts", async () => {
  const old: NewEvent = { kind: "failure", where: "server", why: "NoAnswer" };
  const before = await page(
    summaries(old, old, success, { ...old, where: "hook" }, { ...old, where: "add_note" }),
  );
  assert.deepEqual((await before.overview({ range: "2d" })).ongoing, []);
  const data = await page(
    summaries(
      old,
      old,
      old,
      { ...old, where: "hook" },
      { ...old, where: "add_note" },
      success,
      server,
    ),
  );
  const { rows } = await data.activity({ range: "2d", show: "errors" });
  assert.deepEqual(
    rows
      .filter((row) => row.wholeDay)
      .map((row) => row.failure?.count)
      .sort(),
    [1, 1, 1, 2],
  );
  assert.deepEqual(
    (await data.overview({ range: "2d" })).ongoing.map((row) => row.at),
    [at(6)],
  );
});

test("network codes and request kinds leave one plain server outage", async () => {
  const attempt = {
    kind: "failure",
    source: "feeder",
    v: 1,
    tracked: true,
    where: "server",
    why: "NoAnswer",
  } as const;
  const events: Event[] = [
    { ...attempt, at: at(0), code: "EAI_AGAIN", request: "readFiles" },
    { ...attempt, at: at(1), code: "ECONNREFUSED", request: "writeItem" },
  ];
  const sum = summarizer({ events, damaged: [] }, [], "UTC");
  const data = await page([sum("2031-04-02", now.toISOString())]);
  const { rows } = await data.activity({ range: "2d", show: "errors" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.failure?.count, 2);
  assert.equal(rows[0]?.failure?.sentence, "This computer could not reach the server.");
});

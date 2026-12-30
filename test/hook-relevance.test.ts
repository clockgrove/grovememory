import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { keptBriefs } from "../src/brief.ts";
import { summarizer } from "../src/daily.ts";
import { DaySpending } from "../src/feed.ts";
import { holding } from "../src/holding.ts";
import { look } from "../src/hook.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import type { Judge } from "../src/relevance.ts";
import { LocalFolder } from "../src/storage.ts";
import { type NewEvent, Usage } from "../src/usage.ts";
import { does, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function session(t: TestContext, full = true) {
  const folder = await mkdtemp(join(tmpdir(), "relevance-"));
  t.after(() => rm(folder, { recursive: true }));
  const logs = join(folder, "logs");
  await mkdir(logs);
  await writeFile(join(logs, "gate.jsonl"), "");
  const ready = new Ready(folder);
  const build = async (finish: string) => {
    const record = new MemoryRecord(new LocalFolder(join(folder, finish)), testRedactor());
    const items = [
      ...said("roof", 1, {
        text: `Use ${finish} for the canopy. ${"Allow for heavy rain. ".repeat(30)}`,
      }),
      ...Array.from({ length: full ? 4 : 0 }, (_, i) =>
        said(`path-${i}`, 3 + i, { text: "Pave the walkway. ".repeat(50) }),
      ).flat(),
      ...said("hidden", 6, { applies: ["elsewhere"] }),
    ];
    for (const { receivedAt: _, ...item } of items) await record.add(item);
    await ready.make(record);
    return record;
  };
  const record = await build("copper");
  const confirm = async () => {
    for (const { receivedAt: _, ...item } of said("repeat", 2, does("again", "roof")))
      await record.add(item);
    await ready.make(record);
  };
  const input = { session_id: "shed", hook_event_name: "UserPromptSubmit" };
  const did: NewEvent[] = [];
  const ask = (prompt: string, judge?: Judge) =>
    look(
      { ...input, prompt },
      [logs],
      folder,
      async () => testRedactor({ remove: ["privateword"] }),
      {
        instructions: "Use the memory tools.",
        openHolding: async () => holding(ready, keptBriefs({})),
        judge,
        did,
      },
    );
  const start = await ask("", async () => []);
  await start?.saved();
  const news = () =>
    writeFile(
      join(logs, "gate.jsonl"),
      JSON.stringify({
        uuid: "other",
        timestamp: new Date(Date.now() + 10000).toISOString(),
        sessionId: "gate",
        isSidechain: false,
        type: "user",
        origin: { kind: "human" },
        message: { content: "Leave the gate open." },
      }) + "\n",
    );
  return {
    folder,
    did,
    ask,
    start,
    news,
    build,
    confirm,
    lookFile: join(folder, "looks/shed.json"),
  };
}

// The provider's choices are supplied here. The hook, on-disk record, ready list and logs are real.
test("prompt relevance adds only the selected older decision alongside news", async (t) => {
  const { start, ask, news } = await session(t);
  assert.ok(start?.text.startsWith("Use the memory tools.\n\n"));
  assert.deepEqual(start?.decisions, ["path-3", "path-2", "path-1", "path-0"]);
  t.mock.property(process, "env", { OPENROUTER_API_KEY: "invented" });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    calls.push(String(init.body));
    return Response.json({
      id: "1",
      model: "m",
      answers: { n1: { type: "choice", choice: calls.length === 2 ? "yes" : "no" } },
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
  });
  assert.equal(await ask("Plant bulbs"), undefined);
  await news();
  const result = await ask("Shelter the porch privateword");
  assert.deepEqual(result?.decisions, ["roof"]);
  assert.equal(calls.length, 2);
  assert.deepEqual(result?.relevance, { model: "google/gemini-decision-2", wording: "r1" });
  assert.match(calls[0] ?? "", /Plant bulbs/);
  assert.match(calls[1] ?? "", /Shelter the porch/);
  for (const call of calls) {
    assert.doesNotMatch(call, /privateword|hidden|Pave the walkway/);
    assert.match(call, /Use copper/);
    const { questions, model, provider } = JSON.parse(call);
    assert.deepEqual(Object.keys(questions), ["n1"]);
    assert.equal(model, "google/gemini-decision-2");
    assert.deepEqual(provider, { zdr: true, data_collection: "deny" });
  }
  assert.match(result?.text ?? "", /Use copper/);
  assert.match(result?.text ?? "", /Leave the gate open/);
  assert.ok((result?.text.length ?? Infinity) <= 10000);
});

test("delivered versions survive another prompt and a changed decision can return", async (t) => {
  const { ask, build, lookFile } = await session(t);
  const request = () => ask("Shelter the porch", async () => [true]);
  assert.deepEqual((await request())?.decisions, ["roof"]);
  await (await request())?.saved();
  assert.equal(await request(), undefined);
  assert.doesNotMatch(await readFile(lookFile, "utf8"), /copper|porch/);
  await build("slate");
  assert.match((await request())?.text ?? "", /Use slate/);
});

test("deadline stops optional work and leaves the news intact", async (t) => {
  const { ask, news } = await session(t);
  await news();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  const result = await ask("Shelter the porch", async (_prompt, _lines, abort) => {
    signal = abort;
    t.mock.timers.tick(5000);
    return new Promise(() => {});
  });
  assert.equal(signal?.aborted, true);
  assert.deepEqual(result?.decisions, []);
  assert.match(result?.text ?? "", /Leave the gate open/);
  await result?.saved();
  assert.deepEqual((await ask("Try again", async () => [true]))?.decisions, ["roof"]);
});

test("a list that fits needs no judgement", async (t) => {
  const { ask, start } = await session(t, false);
  assert.deepEqual(start?.decisions, ["roof"]);
  let asked = false;
  assert.equal(
    await ask("Shelter the porch", async () => {
      asked = true;
      return [true];
    }),
    undefined,
  );
  assert.equal(asked, false);
});

test("a later confirmation does not repeat a delivered decision", async (t) => {
  const { ask, confirm } = await session(t);
  const request = () => ask("Shelter the porch", async () => [true]);
  const first = await request();
  assert.deepEqual(first?.decisions, ["roof"]);
  await first?.saved();
  await confirm();
  assert.equal(await request(), undefined);
});

async function paid(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2031-04-02T23:59:59Z") });
  const current = await session(t);
  const usage = new Usage(new LocalFolder(join(current.folder, "usage")), "hook");
  t.mock.property(process, "env", { OPENROUTER_API_KEY: "invented" });
  const provider = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      id: "1",
      model: "m",
      answers: { n1: { type: "choice", choice: "yes" } },
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, cost: 0.25 },
    }),
  );
  return { ...current, usage, provider };
}

test("paid recall counts each call in the dashboard and the UTC ledger", async (t) => {
  const { folder, ask, did, usage } = await paid(t);
  for (let n = 0; n < 2; n++)
    assert.deepEqual((await ask("Shelter the porch"))?.decisions, ["roof"]);
  await usage.add(...did);
  const recorded = await usage.events();
  const charges = recorded.events.filter((one) => one.kind === "hook_charge");
  const model = "google/gemini-decision-2";
  assert.deepEqual(
    charges.map(({ source, model, usd }) => [source, model, usd]),
    [
      ["hook", model, 0.25],
      ["hook", model, 0.25],
    ],
  );
  assert.notEqual(charges[0]?.call, charges[1]?.call);
  const day = "2031-04-02";
  assert.equal(await readFile(join(folder, "spent", day), "utf8"), "0.25\n0.25\n");
  assert.deepEqual(summarizer(recorded, [], "UTC")(day).health.cost, {
    usd: 0.5,
    steps: { relevance: 0.5 },
    models: { [model]: 0.5 },
  });
});

test("a paid refusal reaches the limit before fallback", async (t) => {
  const { folder, ask, news, did, provider } = await paid(t);
  process.env.AI_GATEWAY_API_KEY = "invented";
  const feeder = await DaySpending.publish(folder, 0.25);
  provider.mock.mockImplementationOnce(async () =>
    Response.json({
      answers: { n1: { type: "refusal" } },
      providerMetadata: { gateway: { cost: "0.25" } },
    }),
  );
  await news();
  const result = await ask("Shelter the porch");
  assert.equal(provider.mock.callCount(), 1);
  assert.deepEqual(result?.decisions, []);
  assert.match(result?.text ?? "", /Leave the gate open/);
  assert.deepEqual(
    did.filter((one) => one.kind === "hook_charge").map(({ model, usd }) => [model, usd]),
    [["google/gemini-decision-2", 0.25]],
  );
  assert.equal(await readFile(join(folder, "spent", "2031-04-02"), "utf8"), "0.25\n");
  assert.equal(feeder.isOver(), true);
});

test("the shared limit stops paid lookups but leaves news intact", async (t) => {
  const { folder, ask, news, provider } = await paid(t);
  const feeder = await DaySpending.publish(folder, 1);
  feeder.add(0.75);
  assert.equal(feeder.isOver(), false);
  assert.deepEqual((await ask("Shelter the porch"))?.decisions, ["roof"]);
  assert.equal(feeder.isOver(), true);
  await news();
  const result = await ask("Shelter the porch");
  assert.deepEqual(result?.decisions, []);
  assert.match(result?.text ?? "", /Leave the gate open/);
  assert.equal(provider.mock.callCount(), 1);
  t.mock.timers.tick(1000);
  assert.equal(feeder.isOver(), false);
  assert.deepEqual((await ask("Shelter the porch"))?.decisions, ["roof"]);
  assert.equal(await readFile(join(folder, "spent", "2031-04-03"), "utf8"), "0.25\n");
  feeder.add(0.75);
  assert.equal(feeder.isOver(), true);
  await DaySpending.publish(folder);
  assert.deepEqual((await ask("Shelter the porch"))?.decisions, ["roof"]);
  assert.equal(provider.mock.callCount(), 3);
});

test("two thousand $0.0005 charges stop recall at one dollar", async (t) => {
  const { folder, ask, news, provider } = await paid(t);
  const feeder = await DaySpending.publish(folder, 1);
  await writeFile(join(folder, "spent", "2031-04-02"), "0.0005\n".repeat(1999));
  assert.equal(feeder.isOver(), false);
  feeder.add(0.0005);
  await news();
  const result = await ask("Shelter the porch");
  assert.equal(provider.mock.callCount(), 0);
  assert.match(result?.text ?? "", /Leave the gate open/);
  assert.equal(feeder.isOver(), true);
});

test("a failed charge append reports a failure and keeps the selected decision", async (t) => {
  const { folder, ask, did, usage, provider } = await paid(t);
  await writeFile(join(folder, "spent"), "occupied");
  assert.deepEqual((await ask("Shelter the porch"))?.decisions, ["roof"]);
  assert.equal(provider.mock.callCount(), 1);
  await usage.add(...did);
  const { events } = await usage.events();
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["hook_charge", "failure"],
  );
  const failure = events.find((one) => one.kind === "failure");
  assert.deepEqual(
    [failure?.where, failure?.session, failure?.why],
    ["hook_spending", "shed", "Error"],
  );
});

test("prompt relevance keeps pasted lines marked and redacted", async (t) => {
  const { ask } = await session(t);
  const lines: string[] = [];
  const long = "x".repeat(510);
  await ask(
    `see<pasted_content id="a">${long}\nprivateword\nend</pasted_content id="a">`,
    async (prompt) => {
      lines.push(...prompt.split("\n"));
      return [];
    },
  );
  assert.equal(lines[0], "see");
  assert.equal(lines[1], "[pasted] " + long);
  assert.match(lines[2] ?? "", /^\[pasted\] \[private:[^\]]+\]$/);
  assert.equal(lines[3], "[pasted] end");
});

test("simultaneous hooks keep prompt recall and start instructions with current decisions", async (t) => {
  const { folder, ask, news } = await session(t);
  await news();
  const logs = [join(folder, "logs")];
  const session_id = "shed";
  const redactor = async () => testRedactor();
  const batch = look(
    { session_id, hook_event_name: "PostToolBatch" },
    logs,
    folder,
    redactor,
    {},
    async () => {},
  );
  const prompt = ask("Shelter the porch", async () => [true]);
  const [update, recalled] = await Promise.all([batch, prompt]);
  assert.match(update?.text ?? "", /Leave the gate open/);
  assert.deepEqual(recalled?.decisions, ["roof"]);
  assert.deepEqual(recalled?.told, []);
  await recalled?.saved();
  const again = look({ session_id, hook_event_name: "PostToolBatch" }, logs, folder, redactor);
  const start = look(
    { session_id, hook_event_name: "SessionStart", source: "compact" },
    logs,
    folder,
    redactor,
    {
      instructions: "Use the memory tools.",
      openHolding: async () => holding(new Ready(folder), keptBriefs({})),
    },
  );
  const [, context] = await Promise.all([again, start]);
  assert.ok(context?.text.startsWith("Use the memory tools."));
  assert.deepEqual(context?.decisions, ["path-3", "path-2", "path-1", "path-0"]);
});

test("omissions distinguish a full list from a relevance rejection", async (t) => {
  const { start, news, ask } = await session(t);
  assert.deepEqual(start?.omitted, [{ kind: "decision", id: "roof", reason: "space" }]);
  await news();
  const reply = await ask("Plant bulbs", async () => [false]);
  assert.deepEqual(reply?.omitted, [{ kind: "decision", id: "roof", reason: "relevance" }]);
  assert.deepEqual(reply?.told, ["claude-other"]);
});

test("a silent prompt records why every decision was left out", async (t) => {
  const { ask, did } = await session(t);
  assert.equal(await ask("Plant bulbs", async () => [false]), undefined);
  const row = did.find((e) => e.kind === "told");
  assert.deepEqual(row?.omitted, [{ kind: "decision", id: "roof", reason: "relevance" }]);
  assert.equal(row?.characters, 0);
});

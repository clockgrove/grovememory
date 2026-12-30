import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Daily } from "../src/daily.ts";
import { digestOf } from "../src/digest.ts";
import { createPageData, type PageStore } from "../src/page-data.ts";
import { createSender } from "../src/sending.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { feedRun } from "./helpers/feed.ts";

const day = "2031-04-01";
const path = `daily/${day}.json`;

async function sending(t: TestContext, zone: string, midnight: string) {
  const previous = process.env.GROVEMEMORY_TIME_ZONE;
  process.env.GROVEMEMORY_TIME_ZONE = zone;
  t.after(() => {
    if (previous === undefined) delete process.env.GROVEMEMORY_TIME_ZONE;
    else process.env.GROVEMEMORY_TIME_ZONE = previous;
  });
  const start = Date.parse(midnight);
  t.mock.timers.enable({ apis: ["Date"], now: start - 300_000 });
  const { run, record } = await feedRun(t);
  const root = join(run.options.settings, "usage");
  const local = new LocalFolder(root);
  run.options.usage = new Usage(local, "feeder");
  const remote = new LocalFolder(join(run.options.settings, "remote"));
  const hashes: Record<string, string> = {};
  const sent: string[] = [];
  run.options.server = {
    open: async () => {
      throw new Error("unexpected connection");
    },
    ask: async () => async (url, init) => {
      if (url.startsWith("/v1/items")) return Response.json([]);
      if (init?.body === undefined) return Response.json(hashes);
      const key = url.slice("/v1/files/".length);
      await remote.replace(key, init.body);
      hashes[key] = createHash("md5").update(init.body).digest("hex");
      sent.push(key);
      return new Response();
    },
  };
  const store: PageStore = {
    record,
    isOn: async () => true,
    heard: async () => undefined,
    turn: async () => {},
    async days(from, to) {
      const days: Daily[] = [];
      for (const key of await remote.list("daily")) {
        if (key >= `daily/${from}.json` && key <= `daily/${to}.json`)
          days.push(JSON.parse((await remote.read(key)) ?? ""));
      }
      return days;
    },
  };
  const sender = createSender(
    run,
    () => {},
    () => {},
  );
  t.after(sender.stop);
  const round = async () => {
    sent.length = 0;
    sender.requestRound();
    await sender.over();
  };
  const hook = new Usage(local, "hook");
  const tell = (minutes: number, id: string) =>
    hook.add({
      kind: "told",
      at: new Date(start - minutes * 60_000).toISOString(),
      session: "a",
      on: "SessionStart",
      messages: [id],
      characters: 1,
      left: 0,
    });
  return { round, tell, store, sent, file: join(root, path), local };
}

for (const [zone, midnight] of [
  ["America/Los_Angeles", "2031-04-02T07:00:00Z"],
  ["Pacific/Kiritimati", "2031-04-01T10:00:00Z"],
] as const) {
  test(`the next ordinary round includes late reminders at 23:58 in ${zone}`, async (t) => {
    const { round, tell, store, local } = await sending(t, zone, midnight);
    await tell(10, "early");
    await round();
    assert.equal((await store.days(day, day))[0]?.used.of, 1);
    t.mock.timers.tick(600_000);
    await tell(2, "late");
    await round();
    const saved: Daily = JSON.parse((await local.read(path)) ?? "");
    assert.deepEqual(
      saved.told.map((one) => one.messages),
      [["early"], ["late"]],
    );
    const overview = await createPageData(store).overview({ range: "2d" });
    assert.deepEqual(overview.measures.used, { count: 0, of: 2 });
    const digest = await digestOf(store, "https://memory.example/");
    assert.ok(digest.startsWith(`GroveMemory, ${day}\n`));
    assert.ok(digest.split("\n").includes("Reminders used: 0 of 2 given"));
  });
}

test("an unchanged previous day is neither written nor sent again", async (t) => {
  const { round, file, sent, tell } = await sending(
    t,
    "America/Los_Angeles",
    "2031-04-02T07:00:00Z",
  );
  await tell(10, "early");
  t.mock.timers.tick(600_000);
  await round();
  assert.ok(sent.includes(path));
  await utimes(file, 1, 1);
  t.mock.timers.tick(60_000);
  await round();
  assert.equal((await stat(file)).mtimeMs, 1000);
  assert.ok(!sent.includes(path));
});

test("a missing day stays absent after an ordinary round", async (t) => {
  const { round, tell, store, sent, local } = await sending(
    t,
    "America/Los_Angeles",
    "2031-04-02T07:00:00Z",
  );
  await tell(24 * 60 + 10, "before");
  t.mock.timers.tick(600_000);
  await round();
  assert.deepEqual(await store.days(day, day), []);
  await round();
  assert.equal(await local.read(path), undefined);
  assert.ok(!sent.includes(path));
  const overview = await createPageData(store).overview({ range: "2d" });
  assert.ok(!overview.trend.some((row) => row.day === day));
  const digest = await digestOf(store, "https://memory.example/");
  assert.ok(digest.split("\n").includes("No summary of this day"));
});

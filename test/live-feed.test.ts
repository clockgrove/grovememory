import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { feed } from "../src/feed.ts";
import { readingsOf } from "../src/readings.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { isListed, standings } from "../src/view.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

const old = "Paint the gate green.";
const fresh = "Paint the gate blue.";
const other = "Keep the oak fence.";
const time = (n: number) => new Date(Date.UTC(2031, 2, 1, 0, n)).toISOString();
const line = (n: number, content: string) =>
  JSON.stringify({
    type: "user",
    uuid: `row${n}`,
    sessionId: "garden",
    timestamp: time(n),
    isSidechain: false,
    origin: { kind: "human" },
    promptSource: "queued",
    queueSkipSlashCommands: true,
    message: { role: "user", content },
  }) + "\n";

async function run(mode: "ordered" | "live" | "restart" | "saving") {
  const root = await mkdtemp(join(tmpdir(), "live-"));
  const logs = join(root, "logs");
  const settings = join(root, "settings");
  await mkdir(logs);
  await mkdir(settings);
  const path = join(logs, "garden.jsonl");
  const n = mode === "saving" ? 80 : 24;
  await appendFile(
    path,
    Array.from({ length: n }, (_, i) =>
      line(i, i === n - 1 ? old : i === n - 2 ? other : `Continue step ${i}.`),
    ).join(""),
  );
  const reports: string[] = [];
  if (mode === "saving") {
    const opening = "Inspect the garden fence.";
    await appendFile(join(settings, "not-mine"), opening);
    await appendFile(path, line(n + 2, opening) + line(n + 3, opening));
  }
  const type = () => appendFile(path, line(n, fresh));
  const { models, asked } = scripted({
    writes: { [old]: [{}], [fresh]: [{ does: [["replaces", old]] }], [other]: [{}] },
  });
  const storage = new LocalFolder(join(root, "record"));
  const record = new MemoryRecord(storage, testRedactor());
  const list = async () =>
    [...standings(await record.items(), { at: time(n + 1) }).values()]
      .filter(isListed)
      .map(({ decision }) => decision.text)
      .sort();
  const timeout = AbortSignal.timeout(6000);
  const failed = new Promise<never>((_, reject) =>
    timeout.addEventListener("abort", () =>
      reject(new Error("Feeder did not reach the next checkpoint")),
    ),
  );
  const saved = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const continued = Promise.withResolvers<void>();
  const visible = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const names: string[] = [];
  let arrived = mode === "ordered";
  if (arrived) await type();
  let ending = new AbortController();
  const start = () =>
    feed(
      {
        folders: [logs],
        settings,
        nowCalled: async () => undefined,
        openSearch: async () => search,
        openRecord: () =>
          new MemoryRecord(
            storage,
            testRedactor({
              names: async (text) => {
                names.push(text);
                if (mode === "saving" && !arrived) {
                  arrived = true;
                  await type();
                }
                if (mode === "saving" && text.includes("Continue step 65.")) {
                  resumed.resolve();
                  await release.promise;
                }
                return [];
              },
            }),
            undefined,
            undefined,
            (item) => (written) => {
              if (!written || item.text !== fresh) return;
              if (item.kind === "message") saved.resolve();
              if (item.kind === "decision") {
                if (item.id === `claude-row${n}-d1`) continued.resolve();
                visible.resolve();
                if (item.does.length) finished.resolve();
              }
            },
          ),
        openModels: async () => ({
          ...models,
          async answer(model, ask) {
            const at = asked.length;
            const answer = await models.answer(model, ask);
            const one = asked[at];
            if (one?.what === "find") {
              if (!arrived) {
                arrived = true;
                await type();
                await saved.promise;
              }
              if (
                mode !== "ordered" &&
                mode !== "saving" &&
                one.input.message === "Continue step 8."
              ) {
                resumed.resolve();
                await release.promise;
              }
            }
            return answer;
          },
        }),
        say: (line) => {
          if (line.includes("written by a script")) reports.push(line);
        },
      },
      ending.signal,
    );
  let running = start();
  try {
    if (mode !== "ordered") {
      await Promise.race([resumed.promise, failed]);
      if (mode === "saving") {
        await Promise.race([visible.promise, failed]);
      }
      assert.deepEqual(await list(), [fresh]);
      if (mode === "restart") ending.abort();
      release.resolve();
      if (mode === "restart") {
        await running;
        ending = new AbortController();
        running = start();
      }
    }
    await Promise.race([finished.promise, failed]);
    ending.abort();
    await running;
    const items = await record.items();
    assert.equal(items.filter((item) => item.kind === "message").length, n + 1);
    const states = [...standings(items, { at: time(n + 1) }).values()].map(
      ({ decision, state, by }) => [decision.text, state, by?.text],
    );
    assert.deepEqual(
      states.find(([text]) => text === old),
      [old, "replaced", fresh],
    );
    assert.deepEqual(await list(), [other, fresh]);
    assert.equal(asked.filter((one) => one.what === "find").length, n + 1);
    const result = {
      states,
      calls: asked.map((one) => JSON.stringify(one)).sort(),
      names: [...names].sort(),
    };
    if (mode === "live") {
      // The session continues after history caught up. A reference to the very
      // first decision must follow both changes of reading.
      const first = items.find(
        (item) => item.kind === "decision" && item.text === fresh && !item.does.length,
      );
      assert.ok(first);
      await appendFile(path, line(n + 1, "Thanks."));
      ending = new AbortController();
      running = start();
      await Promise.race([continued.promise, failed]);
      ending.abort();
      await running;
      const after = await record.items();
      const latest = after.find(
        (item) =>
          item.kind === "decision" && item.text === fresh && item.id === `claude-row${n}-d1`,
      );
      assert.ok(latest);
      assert.equal(readingsOf(after).nowOf(first.id), latest.id);
      assert.deepEqual(await list(), [other, fresh]);
    }
    if (mode === "saving") assert.deepEqual(reports, ["written by a script: 2"]);
    return result;
  } finally {
    ending.abort();
    release.resolve();
    saved.resolve();
    await running;
    await rm(root, { recursive: true });
  }
}

test("a live decision stands before history resumes, settles in order and costs the same across a restart", {
  timeout: 15000,
}, async () => {
  const ordered = await run("ordered");
  const live = await run("live");
  assert.deepEqual(live.states, ordered.states);
  assert.deepEqual(await run("restart"), live);
});

test("log growth gets a reading while older messages are still being saved", {
  timeout: 10000,
}, async () => {
  await run("saving");
});

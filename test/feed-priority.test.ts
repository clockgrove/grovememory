import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { feed } from "../src/feed.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

const fresh = "Paint the gate blue.";
const today = Date.parse("2031-05-03T12:00:00Z");
const line = (i: number, content: string) =>
  JSON.stringify({
    type: "user",
    uuid: `row${i}`,
    sessionId: "garden",
    isSidechain: false,
    timestamp: new Date(today + (i - 80) * 60000).toISOString(),
    origin: { kind: "human" },
    promptSource: "queued",
    queueSkipSlashCommands: true,
    message: { role: "user", content },
  }) + "\n";

async function run(t: TestContext, mode: "lookup" | "names" | "limit" | "restart" | "noise") {
  const root = await mkdtemp(join(tmpdir(), "priority-"));
  const logs = join(root, "logs");
  const settings = join(root, "settings");
  await mkdir(logs);
  await mkdir(settings);
  const path = join(logs, "garden.jsonl");
  const link =
    JSON.stringify({ type: "pr-link", prRepository: "robin/shed", sessionId: "garden" }) + "\n";
  const history = Array.from({ length: 80 }, (_, i) => line(i, `Continue step ${i}.`)).join("");
  const live = line(80, fresh);
  await writeFile(
    path,
    (mode === "lookup" ? link : "") + history + (mode === "names" || mode === "lookup" ? live : ""),
  );

  const storage = new LocalFolder(join(root, "record"));
  const { models, asked } = scripted({ writes: { [fresh]: [{}] } });
  let now = today;
  let tomorrow = () => {};
  let retry = () => {};
  let lookups = 0;
  let attempts = 0;
  let appended = false;
  let charged = false;
  const saved = Promise.withResolvers<void>();
  const spentDay = Promise.withResolvers<void>();
  const found = Promise.withResolvers<void>();
  const reads: string[] = [];
  const batches: string[] = [];
  let ending = new AbortController();
  const start = () =>
    feed(
      {
        folders: [logs],
        settings,
        mostUsd: 1,
        clock: {
          now: () => new Date(now),
          after(ms, call) {
            if (ms > 0) tomorrow = call;
            else if (mode === "names") retry = call;
            else queueMicrotask(call);
            return () => {};
          },
        },
        nowCalled: async () => {
          if (++lookups === 1) throw new TypeError();
          return { address: "robin/shed", id: "1", push: true };
        },
        openSearch: async () => search,
        openRecord: () =>
          new MemoryRecord(
            storage,
            testRedactor({
              names: async (text) => {
                if (mode === "names") {
                  if (text.includes(fresh)) {
                    if (++attempts <= 3) throw new TypeError();
                  } else {
                    retry();
                    retry = () => {};
                  }
                }
                if (mode === "noise" && !appended) {
                  appended = true;
                  await appendFile(path, '{"type":"progress"}\n');
                }
                return [];
              },
            }),
            undefined,
            undefined,
            (item) => (written) => {
              if (written && item.kind === "message" && item.text === fresh) saved.resolve();
            },
          ),
        openModels: async (spent) => ({
          ...models,
          async answer(model, ask) {
            const at = asked.length;
            const answer = await models.answer(model, ask);
            const one = asked[at];
            if (one?.what === "find") {
              const message = one.input.message;
              reads.push(message);
              if (mode === "noise") found.resolve();
              if ((mode === "limit" || mode === "restart") && !appended) {
                appended = true;
                await appendFile(path, live);
                await saved.promise;
              }
              if (message === fresh) {
                if (mode === "limit" && !charged) {
                  charged = true;
                  spent(model, 1);
                } else found.resolve();
              }
            }
            return answer;
          },
        }),
        say(line) {
          if (line.includes("spending limit")) spentDay.resolve();
          if (line.startsWith("messages: ") && line.includes(" messages,"))
            batches.push(line.split(",")[0] ?? "");
        },
      },
      ending.signal,
    );
  let running = start();
  t.after(async () => {
    ending.abort();
    saved.resolve();
    await running;
    await rm(root, { recursive: true });
  });
  if (mode === "restart") {
    await saved.promise;
    ending.abort();
    await running;
    ending = new AbortController();
    running = start();
  }
  if (mode === "limit") {
    await spentDay.promise;
    now += 86400000;
    tomorrow();
  }
  await found.promise;
  ending.abort();
  await running;
  return { reads, batches, lookups, attempts };
}

test("a delayed first GitHub lookup keeps history behind current messages", {
  timeout: 10000,
}, async (t) => {
  const { reads, lookups } = await run(t, "lookup");
  assert.ok(lookups >= 2);
  assert.equal(reads[0], fresh);
});

test("a failed live save keeps priority on retry while history progresses", {
  timeout: 10000,
}, async (t) => {
  const { reads, attempts } = await run(t, "names");
  assert.equal(attempts, 4);
  assert.equal(reads[0], fresh);
});

test("a spending stop preserves the unfinished live reading for tomorrow", {
  timeout: 10000,
}, async (t) => {
  const { reads } = await run(t, "limit");
  assert.deepEqual(reads.slice(8, 10), [fresh, fresh]);
});

test("a saved unread arrival goes first after restart", { timeout: 10000 }, async (t) => {
  const { reads } = await run(t, "restart");
  assert.equal(reads[8], fresh);
});

test("a progress row leaves the history save uninterrupted", { timeout: 10000 }, async (t) => {
  const { batches } = await run(t, "noise");
  assert.deepEqual(batches, ["messages: 80 messages"]);
});

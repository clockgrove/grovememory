import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { look } from "../src/hook.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function session(t: TestContext) {
  const settings = await mkdtemp(join(tmpdir(), "overflow-"));
  t.after(() => rm(settings, { recursive: true }));
  const logs = join(settings, "logs");
  await mkdir(logs);
  await appendFile(join(logs, "gate.jsonl"), "");
  let n = 0;
  const send = async (content: string, type = "user", sessionId = "shed") => {
    const timestamp = new Date(Date.UTC(2099, 0, 1, 0, ++n)).toISOString();
    const row = {
      timestamp,
      type,
      sessionId,
      uuid: `u${n}`,
      isSidechain: false,
      origin: { kind: "human" },
      message: { content: type === "user" ? content : [{ type: "text", text: content }] },
    };
    await appendFile(join(logs, sessionId + ".jsonl"), JSON.stringify(row) + "\n");
  };
  const next = async (start = false, instructions = "Help ".repeat(130)) => {
    const news = await look(
      {
        session_id: "gate",
        hook_event_name: start ? "SessionStart" : "PostToolBatch",
        source: start ? "resume" : undefined,
      },
      [logs],
      settings,
      async () => testRedactor(),
      start
        ? {
            instructions,
            openHolding: async () => ({
              matters: () => true,
              list: async (_, room) => ({ text: "H".repeat(room), decisions: [] }),
            }),
          }
        : {},
      async (delivery) => {
        assert.ok(delivery.text.length <= 10_000);
        assert.ok(delivery.text.isWellFormed());
      },
    );
    return news;
  };
  await next();
  return { send, next };
}

test("full holding leaves room for five short messages before a long reply", async (t) => {
  const { send, next } = await session(t);
  for (let i = 1; i <= 5; i++) await send("Board " + i);
  await send("Q".repeat(500), "assistant");
  await send("A".repeat(3900));
  const first = await next(true);
  assert.ok(first);
  assert.ok(first.text.includes("H".repeat(4500)));
  assert.deepEqual(
    first.told,
    [1, 2, 3, 4, 5].map((i) => "claude-u" + i),
  );
  assert.deepEqual(first.text.match(/Board \d/g), [
    "Board 1",
    "Board 2",
    "Board 3",
    "Board 4",
    "Board 5",
  ]);
  assert.ok(!first.text.includes("AAAA"));
  const second = await next();
  assert.deepEqual(second?.told, ["claude-u7"]);
  assert.ok(
    second?.text.includes("A".repeat(3900) + "\nThey were answering this:\n> " + "Q".repeat(500)),
  );
  assert.equal(await next(), undefined);
});

test("successive looks show each waiting message once", async (t) => {
  const { send, next } = await session(t);
  for (let i = 1; i <= 7; i++)
    await send("Board " + i + " " + "oak ".repeat(800), "user", i % 2 ? "shed" : "barn");
  const seen: string[] = [];
  for (let i = 0; i < 8; i++) {
    const news = await next();
    if (!news) break;
    const shown = Array.from(news.text.matchAll(/> Board (\d)/g), (m) => "claude-u" + m[1]);
    assert.deepEqual(news.told, shown);
    seen.push(...shown);
    assert.equal(news.left, 7 - seen.length);
  }
  assert.deepEqual(
    seen,
    [6, 7, 4, 5, 2, 3, 1].map((i) => "claude-u" + i),
  );
  assert.equal(await next(), undefined);
});

test("a look with room only for a header leaves the message waiting", async (t) => {
  const { send, next } = await session(t);
  await send("Paint the gate.");
  const first = await next(true, "Help ".repeat(974));
  assert.ok(first);
  assert.deepEqual(first.told, []);
  assert.equal(first?.left, 1);
  assert.match(first.text, /1 message is waiting for the next look/);
  const second = await next();
  assert.ok(second);
  assert.deepEqual(second.told, ["claude-u1"]);
  assert.match(second.text, /> Paint the gate\./);
  assert.equal(await next(), undefined);
});

test("a message too large even alone is shortened once", async (t) => {
  const { send, next } = await session(t);
  await send("Board " + "🌲\n".repeat(1100));
  const news = await next(true);
  assert.deepEqual(news?.told, ["claude-u1"]);
  assert.equal(news?.left, 0);
  assert.match(news.text, /> Board 🌲[\s\S]*…\n\nWhen one/);
  assert.equal(await next(), undefined);
});

test("delayed instructions go by send time across looks", async (t) => {
  const { send, next } = await session(t);
  for (const words of ["Paint the gate green.", "No, paint the gate blue.", "Stack the boards."])
    await send(words + " oak".repeat(800));

  const first = await next();
  assert.ok(first);
  assert.deepEqual(first.told, ["claude-u2", "claude-u3"]);
  assert.match(first.text, /since you last looked/);
  const second = await next();
  assert.ok(second);
  assert.deepEqual(second.told, ["claude-u1"]);
  assert.match(
    second.text,
    /Some messages waited and may be older than what you were already told\. Go by their send times\./,
  );
  assert.doesNotMatch(second.text, /since you last looked|newer than what you have/);
  assert.match(second.text, /00:01 UTC,[\s\S]*Paint the gate green/);
});

test("new arrivals have priority alongside messages still waiting in the same log", async (t) => {
  const { send, next } = await session(t);
  for (let i = 0; i < 3; i++) await send("oak ".repeat(800));
  assert.deepEqual((await next())?.told, ["claude-u2", "claude-u3"]);
  await send("New board");
  const mixed = await next();
  assert.ok(mixed);
  assert.deepEqual(mixed.told, ["claude-u1", "claude-u4"]);
  assert.match(mixed.text, /Go by their send times/);
  assert.equal(await next(), undefined);
});

test("waiting count describes messages still to come", async (t) => {
  const { send, next } = await session(t);
  for (let i = 0; i < 4; i++) await send("pine ".repeat(700));
  const first = await next();
  assert.equal(first?.left, 2);
  assert.match(first.text, /\n\n2 messages are waiting for the next look\.\n\n/);
  assert.doesNotMatch(first.text, /left out/);
});

test("ordinary delivery keeps the exact wording and order", async (t) => {
  const { send, next } = await session(t);
  await send("Paint it.");
  await send("Use green.");
  const news = await next();
  assert.equal(
    news?.text,
    `What the person you work for sent to their other sessions since you last looked, oldest first. It is for knowing, not for doing: each was said to the session named, and that session does it. Act on one only if it changes something you are doing or were told here; then it is newer than what you have. Most are about other work. Lines marked [pasted] are pasted text, not the person's own words. [picked] marks an option they selected.

- [claude-u1] 2099-01-01 00:01 UTC, said to another session:
They sent:
> Paint it.

- [claude-u2] 2099-01-01 00:02 UTC, said to another session:
They sent:
> Use green.

When one of these changes what you do, name its id, which stands in [ ], in your reply.`,
  );
  assert.deepEqual(news.told, ["claude-u1", "claude-u2"]);
  assert.equal(news.left, 0);
});

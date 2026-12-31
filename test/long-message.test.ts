import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { handOver } from "../src/hook.ts";
import { messagesIn } from "../src/logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { saveMessages } from "../src/save-logs.ts";
import { LocalFolder } from "../src/storage.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function logged(
  t: TestContext,
  text: string,
  agent: "claude-code" | "codex" | "copilot" = "claude-code",
  names: string[] = [],
  remove: string[] = [],
) {
  const root = await mkdtemp(join(tmpdir(), "gate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "session-state", "logs");
  const path = join(
    folder,
    {
      "claude-code": "shed.jsonl",
      codex: "rollout-2031-04-01T10-00-00-shed.jsonl",
      copilot: "events.jsonl",
    }[agent],
  );
  await mkdir(folder, { recursive: true });
  const rows =
    agent === "codex"
      ? [
          {
            type: "session_meta",
            payload: { id: "shed", cwd: root, source: "cli", originator: "codex_cli_rs" },
          },
          { type: "event_msg", payload: { type: "user_message", message: text } },
        ]
      : agent === "copilot"
        ? [
            {
              id: "start",
              type: "session.start",
              data: { sessionId: "logs", producer: "copilot-agent", context: { cwd: root } },
            },
            { id: "turn", type: "user.message", data: { clientTurnId: "one", content: text } },
          ]
        : [
            {
              type: "user",
              sessionId: "shed",
              uuid: "one",
              origin: { kind: "human" },
              message: { role: "user", content: text },
            },
          ];
  await writeFile(
    path,
    rows
      .map((row) => JSON.stringify({ ...row, timestamp: "2031-04-01T10:00:00.000Z" }) + "\n")
      .join(""),
  );
  const messages = await messagesIn([folder]);
  const [message] = messages;
  assert.ok(message);
  assert.equal(message.agent, agent);
  const redactor = testRedactor({ names, remove });
  const record = new MemoryRecord(new LocalFolder(join(root, "record")), redactor);
  return {
    news: async () => (await handOver(messages, redactor)).text,
    save: async () => {
      assert.equal((await saveMessages(record, messages.values())).added, 1);
      const saved = await record.get(message.id);
      assert.ok(saved?.kind === "message");
      return saved;
    },
  };
}

const first = "Check the gate.";
const last = "Leave the hinge dry.";
const long = first + "\n" + "x".repeat(5000) + "\n" + last;
test("both sentences saved around a Codex or Copilot paste", async (t) => {
  for (const agent of ["codex", "copilot"] as const) {
    const saved = await (await logged(t, long, agent)).save();
    assert.equal(
      saved.text,
      long.slice(0, 2000) + `\n[cut from ${long.length} characters]\n` + long.slice(-2000),
    );
    assert.ok(saved.pointer);
  }
});

test("both sentences in news for another session", async (t) => {
  for (const agent of ["codex", "copilot"] as const) {
    const news = await (await logged(t, long, agent)).news();
    assert.ok(news.includes("> " + first + "\n"));
    assert.ok(news.includes("\n> " + last));
  }
});

test("paste marks survive a cut inside the line or the mark", async (t) => {
  for (const offset of [3, 65]) {
    const paste =
      '<pasted_content id="a">' + "z".repeat(100) + '\nsecond\u2028third</pasted_content id="a">';
    const marked = "[pasted] " + "z".repeat(100) + "\n[pasted] second\u2028[pasted] third";
    const end = "\n" + "b".repeat(2000 - marked.length + offset - 1);
    const saved = await (await logged(t, "a".repeat(2500) + "\n" + paste + end)).save();
    const [head, tail] = saved.text.split(/\n\[cut from \d+ characters\]\n/);
    assert.equal(tail, "[pasted] " + marked.slice(Math.max(offset, 9)) + end);
    assert.ok(head && head.length + tail.length <= 4000);
  }
});

test("emoji across both cuts leave no half or replacement character", async (t) => {
  const edge = "a".repeat(1999);
  const saved = await (await logged(t, edge + "🌳middle🌻" + edge)).save();
  assert.equal(saved.text, edge + "\n[cut from 4008 characters]\n" + edge);
});

test("private values crossing either cut leave no fragments", async (t) => {
  const person = "Quill Fernwood";
  const credential = "gidx_gate_" + "a".repeat(32) + "_" + "b".repeat(64);
  const block = "-----BEGIN PRIVATE KEY-----" + "z".repeat(700) + "-----END PRIVATE KEY-----";
  for (const value of [person, credential, block]) {
    const edge = "x".repeat(1992);
    const text = edge + " " + value + " " + "m".repeat(1500) + " " + value + " " + edge;
    const saved = await (await logged(t, text, "claude-code", [person])).save();
    assert.equal(saved.text, edge + " " + `\n[cut from ${text.length} characters]\n` + " " + edge);
  }
  const edge = "x".repeat(1992);
  const text = "m".repeat(3500) + " password=" + " ".repeat(400) + "acorn7hazelnut " + edge;
  const log = await logged(t, text);
  assert.equal(
    (await log.save()).text,
    "m".repeat(2000) + `\n[cut from ${text.length} characters]\n ` + edge,
  );
  assert.ok(!(await log.news()).includes("hazelnut"));
});

test("unchanged text and no pointer through 4000 units", async (t) => {
  for (const text of [first, "q".repeat(3998) + "🌳"]) {
    const saved = await (await logged(t, text)).save();
    assert.equal(saved.text, text);
    assert.equal(saved.pointer, undefined);
  }
});

test("shrinking secrets never expose the outer edges of name context", async (t) => {
  const person = "Quill Fernwood";
  const key = "-----BEGIN PRIVATE KEY-----" + "z".repeat(1650) + "-----END PRIVATE KEY-----";
  const left = (first + "\n" + key + "\n").padEnd(2294, "x") + " ";
  const right = " " + ("\n" + key + "\n" + last).padStart(2293, "y");
  const text = left + person + " middle " + person + right;
  const log = await logged(t, text, "codex", [], [person]);
  for (const result of [(await log.save()).text, await log.news()]) {
    assert.ok(result.includes(first) && result.includes(last));
    assert.equal(result.match(/\[secret:[a-f0-9]{10}\]/g)?.length, 2);
    assert.doesNotMatch(result, /Quill|rnwood/);
  }
});

test("a distant label still protects a credential inside the retained end", async (t) => {
  const edge = "x".repeat(1900);
  const text = "m".repeat(3500) + " password=" + " ".repeat(700) + "acorn7hazelnut " + edge;
  const log = await logged(t, text, "copilot");
  for (const result of [(await log.save()).text, await log.news()]) {
    assert.doesNotMatch(result, /acorn|hazelnut/);
    assert.match(result, /\[secret:[a-f0-9]{10}\] x{1900}/);
  }
});

test("a value that has its label in the middle is a credential at both ends too", async (t) => {
  const fill = "a dry plank and a rope\n".repeat(200);
  const text = `Ask about acorn7hazelnut.\n${fill}DB_PASSWORD=acorn7hazelnut\n${fill}Why is acorn7hazelnut refused?`;
  for (const agent of ["claude-code", "codex", "copilot"] as const) {
    const log = await logged(t, text, agent);
    for (const result of [(await log.save()).text, await log.news()]) {
      assert.doesNotMatch(result, /hazelnut/);
      assert.match(result, /Ask about \[secret:[a-f0-9]{10}\]\./);
      assert.match(result, /Why is \[secret:[a-f0-9]{10}\] refused\?/);
      assert.doesNotMatch(result, /DB_PASSWORD/);
    }
  }
});

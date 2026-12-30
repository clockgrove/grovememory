import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { connect } from "../src/connect.ts";
import { look } from "../src/hook.ts";
import { messagesIn } from "../src/logs.ts";
import { MemoryRecord } from "../src/record.ts";
import { saveMessages } from "../src/save-logs.ts";
import { LocalFolder } from "../src/storage.ts";
import { testRedactor } from "./helpers/redactor.ts";

type Turn = { n: number; text: string };
interface Log {
  path: (session: string) => string;
  head: (session: string, n: number, of?: string) => object;
  turn: (turn: Turn, written?: number) => object[];
}
/** The first two minutes are over when the hook first looks. */
const start = Date.now() - 150_000;
const at = (n: number) => new Date(start + n * 60_000).toISOString();

/** Codex writes copied rows with the time of the fork. A turn keeps the time that it started. */
const codex: Log = {
  path: (id: string) => join("2031", "04", "01", `rollout-${id}.jsonl`),
  head: (id: string, n: number, of?: string) => ({
    timestamp: at(n),
    type: "session_meta",
    payload: { id, timestamp: at(n), source: "cli", forked_from_id: of },
  }),
  turn: ({ n, text }: Turn, written = n) => {
    const row = (payload: object) => ({ timestamp: at(written), type: "event_msg", payload });
    const started_at = Math.floor(Date.parse(at(n)) / 1000);
    return [
      row({ type: "task_started", turn_id: `turn-${n}`, started_at }),
      row({ type: "user_message", message: text }),
    ];
  },
};
/** Copilot copies a row as it is, with its id and time. */
const copilot: Log = {
  path: (id) => join(id, "events.jsonl"),
  head: (sessionId, n) => ({
    timestamp: at(n),
    type: "session.start",
    data: { sessionId, context: {} },
  }),
  turn: ({ n, text }) => [
    {
      timestamp: at(n),
      type: "user.message",
      id: `event-${n}`,
      data: { content: text, clientTurnId: `turn-${n}` },
    },
  ],
};

for (const [agent, folder, log] of [
  ["Codex", "sessions", codex],
  ["Copilot", "session-state", copilot],
] as const)
  test(`a fork in ${agent} repeats no message, brings back none and is no news`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "orchard-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const logs = join(root, folder);
    const settings = join(root, "settings");
    const write = async (id: string, ...rows: object[]) => {
      const path = join(logs, log.path(id));
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, rows.map((row) => JSON.stringify(row) + "\n").join(""));
    };
    const record = new MemoryRecord(new LocalFolder(join(root, "record")), testRedactor());
    const texts = async () => {
      await saveMessages(record, (await messagesIn([logs])).values());
      return (await record.items())
        .flatMap((one) => (one.kind === "message" ? one.text : []))
        .sort();
    };
    const news = async () => {
      const input = { session_id: "gate", hook_event_name: "UserPromptSubmit", cwd: root };
      const told = await look(input, [logs], settings, async () => testRedactor());
      await told?.saved();
      return told?.text ?? "";
    };
    const [pears, keep, prune] = [
      { n: 1, text: "Leave the pear trees." },
      { n: 2, text: "Yes, keep them all." },
      { n: 6, text: "Prune the plums." },
    ];

    await write("fruit", log.head("fruit", 0), ...log.turn(pears), ...log.turn(keep));
    assert.deepEqual(await texts(), [pears.text, keep.text]);
    const erased = (await record.items()).find(
      (one) => one.kind === "message" && one.text === pears.text,
    );
    await record.erase([erased?.id ?? ""]);
    await connect(settings, "gate", true);
    await news();

    await write("shed", log.head("shed", 3), ...log.turn({ n: 4, text: keep.text }));
    assert.match(await news(), /Yes, keep them all\./);
    await write(
      "graft",
      log.head("graft", 5, "fruit"),
      ...[pears, keep].flatMap((turn) => log.turn(turn, 5)),
      ...log.turn(prune),
    );
    const told = await news();
    assert.match(told, /Prune the plums\./);
    assert.doesNotMatch(told, /pear trees|keep them/);

    assert.deepEqual(await texts(), [prune.text, keep.text, keep.text]);
    assert.deepEqual(await texts(), [prune.text, keep.text, keep.text]);
  });

test("Codex messages of the same time each have an id, also when more is added", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "orchard-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "rollout.jsonl");
  const same = { n: 1, text: "Go on." };
  const add = (...rows: object[]) =>
    appendFile(path, rows.map((row) => JSON.stringify(row) + "\n").join(""));
  const ids = async () => (await messagesIn([root])).map(({ id }) => id);
  await add(codex.head("fruit", 0), ...codex.turn(same), ...codex.turn(same));
  const first = await ids();
  await add(...codex.turn({ n: 2, text: "Go on." }));
  const all = await ids();
  assert.equal(new Set(all).size, 3);
  assert.deepEqual(all.slice(0, 2), first);
});

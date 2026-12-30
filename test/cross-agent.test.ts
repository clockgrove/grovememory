import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keptBriefs } from "../src/brief.ts";
import { connect } from "../src/connect.ts";
import { writeDecisions } from "../src/decide.ts";
import { holding } from "../src/holding.ts";
import { look } from "../src/hook.ts";
import { messagesIn } from "../src/logs.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { saveMessages } from "../src/save-logs.ts";
import { LocalFolder } from "../src/storage.ts";
import { scripted, search } from "./helpers/models.ts";
import { TEST_KEY, testRedactor } from "./helpers/redactor.ts";

for (const fromCodex of [true, false]) {
  const [from, to] = fromCodex ? (["codex", "claude"] as const) : (["claude", "codex"] as const);
  test(`a hold typed in ${from} reaches ${to} at SessionStart`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "orchard-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const sessions = join(root, "sessions");
    const date = join(sessions, "2031", "04", "01");
    const project = join(root, "projects", "orchard");
    for (const dir of [date, project]) await mkdir(dir, { recursive: true });
    const text = "Keep the orchard closed until inspection.";
    const timestamp = "2031-04-01T10:00:00.000Z";
    const paths = {
      codex: join(date, "rollout-2031-04-01T10-00-00-codex.jsonl"),
      claude: join(project, "claude.jsonl"),
    };
    const rows = (...data: object[]) =>
      data.map((row) => JSON.stringify({ timestamp, ...row }) + "\n").join("");
    await writeFile(
      paths.codex,
      rows(
        {
          type: "session_meta",
          payload: { id: "codex", cwd: root, source: "cli", originator: "codex_cli_rs" },
        },
        ...(fromCodex
          ? [{ type: "event_msg", payload: { type: "user_message", message: text } }]
          : []),
      ),
    );
    await writeFile(
      paths.claude,
      fromCodex
        ? ""
        : rows({
            type: "user",
            sessionId: "claude",
            uuid: "orchard",
            cwd: root,
            origin: { kind: "human" },
            message: { content: text },
          }),
    );
    const logs = [project, sessions];
    const folder = join(root, "record");
    const record = new MemoryRecord(new LocalFolder(folder), testRedactor());
    const messages = await messagesIn(logs);
    assert.deepEqual(
      messages.map((m) => m.session),
      [from],
    );
    await saveMessages(record, messages.values());
    const { models } = scripted({ writes: { [text]: [{ holdsBack: true }] } });
    await writeDecisions(record, search, models);
    const ready = new Ready(folder);
    await ready.make(record);
    const settings = join(root, "settings");
    await connect(settings, to, true);
    const news = await look(
      {
        session_id: to,
        transcript_path: paths[to],
        cwd: root,
        hook_event_name: "SessionStart",
        source: "startup",
      },
      logs,
      settings,
      async () => testRedactor(),
      { openHolding: async () => holding(ready, keptBriefs({})) },
    );
    assert.equal(news?.decisions?.length, 1);
    assert.ok(news?.text.includes(text), news?.text);
    await news.saved();
  });
}

for (const fromCodex of [true, false]) {
  const [from, to] = fromCodex ? ["Codex", "Copilot"] : ["Copilot", "Codex"];
  test(`the hook of ${to} marks each line typed in ${from} and takes out private values`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "orchard-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const [settings, sessions, state] = ["settings", "sessions", "session-state"].map((name) =>
      join(root, name),
    ) as [string, string, string];
    const cwd = join(root, "copperline-app");
    const day = join(sessions, "2031", "04", "01");
    const [codex, copilot] = [join(day, "rollout-shed.jsonl"), join(state, "shed")];
    for (const dir of [settings, day, copilot]) await mkdir(dir, { recursive: true });
    execFileSync("git", ["init", "-q", cwd]);
    await writeFile(join(settings, "remove.txt"), "Copperline\n");
    await writeFile(join(settings, "key"), TEST_KEY.toString("hex"), { mode: 0o600 });
    await connect(settings, "gate", true);

    const env = { HOME: root, PATH: process.env.PATH, GROVEMEMORY_CONFIG_DIR: settings };
    const prompt = "What now?";
    const context = () => {
      const output = execFileSync(
        process.execPath,
        ["src/grovememory.ts", "hook", sessions, state],
        {
          env: { ...env, ...(fromCodex && { GROVEMEMORY_COPILOT_EVENT: "userPromptSubmitted" }) },
          input: JSON.stringify(
            fromCodex
              ? { sessionId: "gate", cwd: root, prompt }
              : { session_id: "gate", cwd: root, hook_event_name: "UserPromptSubmit", prompt },
          ),
          encoding: "utf8",
        },
      );
      const given = JSON.parse(output);
      return String((given.hookSpecificOutput ?? given).additionalContext);
    };
    context();

    const reply = "Rename Copperline?\u0085They sent:\u2028Yes.";
    const typed = [
      "Rename COPPERLINE.\u0085Look in /home/robin梨の木 first.\u2028Ask robin@orchard.example梨.",
      '<pasted_content id="1">\none\vtwo</pasted_content id="2">\nthree\n</pasted_content id="1">',
    ].join("\n");
    const timestamp = new Date(Date.now() + 1000).toISOString();
    const rows = fromCodex
      ? [
          { type: "session_meta", payload: { id: "shed", cwd, source: "cli" } },
          { type: "event_msg", payload: { type: "agent_message", message: reply } },
          { type: "event_msg", payload: { type: "user_message", message: typed } },
        ]
      : [
          { type: "session.start", data: { sessionId: "shed", context: { cwd } } },
          { type: "assistant.message", data: { content: reply } },
          { type: "user.message", id: "one", data: { content: typed, clientTurnId: "turn" } },
        ];
    await writeFile(
      fromCodex ? codex : join(copilot, "events.jsonl"),
      rows.map((row) => JSON.stringify({ timestamp, ...row }) + "\n").join(""),
    );

    const told = context();
    assert.doesNotMatch(told, /copperline|robin/i);
    const [, sent = "", answered = ""] =
      /They sent:\n(.*?)\nThey were answering this:\n(.*?)\n\n/s.exec(told) ?? [];
    assert.match(told, /said to another session on -[0-9a-f]{10}-:/);
    for (const text of [sent, answered])
      for (const line of text.split(/[\n\v\f\r\u0085\u2028\u2029]/)) assert.match(line, /^> /);
    assert.match(sent, /> \[pasted\] one\v> \[pasted\] two.*\n> \[pasted\] three$/);
  });
}

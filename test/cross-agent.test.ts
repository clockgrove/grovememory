import assert from "node:assert/strict";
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
import { testRedactor } from "./helpers/redactor.ts";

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

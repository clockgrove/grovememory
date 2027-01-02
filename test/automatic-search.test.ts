import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import { home } from "./helpers/setup.ts";

const content = "Glaze the lantern in cobalt.";
const query = { query: "cobalt" };

async function searchOnly(t: TestContext) {
  const h = await home(t);
  const project = join(h.logs, "pots");
  await mkdir(project);
  await writeFile(
    join(project, "kiln.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "lamp",
      sessionId: "kiln",
      timestamp: "2031-04-01T09:00:00Z",
      origin: { kind: "human" },
      message: { role: "user", content },
    }) + "\n",
  );
  h.cli(["setup", "--search-only"]);
  await scanHistory({ roots: [h.logs], settings: h.settings, record: h.env.GROVEMEMORY_DIR });
  return h;
}

for (const [agent, key] of [
  ["Claude Code", "CLAUDE_CODE_SESSION_ID"],
  ["Codex", "CODEX_THREAD_ID"],
  ["Copilot CLI", "COPILOT_AGENT_SESSION_ID"],
] as const) {
  test(`entry 1 ${agent} gets search help and finds history without connecting by hand`, async (t) => {
    const h = await searchOnly(t);
    Object.assign(h.env, { [key]: "orchard" });
    const hook = (fields: object, event?: string) =>
      execFileSync(process.execPath, ["src/grovememory.ts", "hook"], {
        input: JSON.stringify({ cwd: h.root, ...fields }),
        env: event ? { ...h.env, GROVEMEMORY_COPILOT_EVENT: event } : h.env,
        encoding: "utf8",
      });
    if (agent === "Copilot CLI") {
      const fields = { sessionId: "orchard" };
      assert.equal(hook(fields, "sessionStart"), "");
      assert.match(
        JSON.parse(hook(fields, "userPromptSubmitted")).additionalContext,
        /session past_find/,
      );
    } else {
      const output = hook({
        session_id: "orchard",
        hook_event_name: "SessionStart",
        source: "startup",
        ...(agent === "Codex" && { transcript_path: join(h.root, "rollout-orchard.jsonl") }),
      });
      assert.match(JSON.parse(output).hookSpecificOutput.additionalContext, /session past_find/);
    }
    assert.ok(h.cli(["session", "past_find", JSON.stringify(query)]).includes(content));
  });
}

test("entry 2 all four past tools answer in a shell without a session id", async (t) => {
  const h = await searchOnly(t);
  assert.ok(
    h.cli(["session", "past_find", "lantern", "cobalt", "--session", "kiln"]).includes(content),
  );
  for (const [name, args] of Object.entries({
    past_find: query,
    past_grep: { pattern: "cobalt" },
    past_read: { session: "kiln", at: "2031-04-01T10:00" },
    past_typed: {},
  })) {
    const answer = h.cli(["session", name, JSON.stringify(args)]);
    assert.ok(answer.includes(content), name + ": " + answer);
  }
});

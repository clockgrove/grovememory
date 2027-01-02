import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function run(home: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["src/grovememory.ts", ...args], {
    encoding: "utf8",
    env: { HOME: home, PATH: home, CLAUDE_CODE_SESSION_ID: "orchard" },
  });
  assert.equal(status, 1, stdout + stderr);
  return { stdout, stderr };
}

test("setup reports each missing part once in an empty home", () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "setup-"));
  const { stdout, stderr } = run(home.path, "setup", "--check");
  assert.equal(stderr, "");
  const lines = stdout.trimEnd().split("\n");
  assert.match(lines.pop()!, /^Optional Cloudflare server /);
  assert.deepEqual(lines, [
    "Antigravity logs and Antigravity hook skipped (not detected).",
    "Claude logs and Claude hook skipped (not detected).",
    "Codex logs and Codex hook skipped (not detected).",
    "Copilot logs and Copilot hook skipped (not detected).",
    "Pi Roam search block skipped (not detected).",
    "Node 26+ OK",
    "git is missing or invalid, so see https://git-scm.com/downloads.",
    "gh is missing or invalid, so see https://cli.github.com/.",
    "Models key (0600) is missing.",
    "Start Antigravity CLI, Claude Code, Codex, GitHub Copilot CLI, OpenCode or Pi Roam once to create session logs.",
    "History has no start time or import choice.",
    "Daily spending limit is missing or invalid.",
    "Daily judging limit $0.50 OK",
    "Search models are missing or invalid.",
    "Feeder service is missing or invalid.",
    "Run grovememory setup to finish or repair the installation.",
  ]);
});

test("first-run commands explain missing inputs and disconnected sessions", () => {
  using home = mkdtempDisposableSync(join(tmpdir(), "first-run-"));
  for (const [args, message] of [
    [["service", "status"], "Run grovememory setup to install the feeder service."],
    [["export"], "Give the folder to write to, new or empty."],
    [["feed"], "The record is empty, so choose --since <time> or --all, or run grovememory setup."],
    [["redact-again"], "Name at least one folder of logs."],
    [["reread"], "Name at least one message to read again."],
    [
      ["session", "what_holds"],
      "This session is not connected to GroveMemory. Run grovememory connect on in Claude Code.",
    ],
  ] as const)
    assert.deepEqual(
      run(home.path, ...args),
      { stdout: "", stderr: message + "\n" },
      args.join(" "),
    );
});

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

// Run with Copilot CLI 1.0.129 on PATH. Installation alone does not load inline hooks.
test("Copilot loads the installed skills without Claude hooks or plugin errors", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "copilot-plugin-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  // Install exactly the tracked repository, excluding local dependencies and working files.
  const source = join(home, "source");
  const archive = join(home, "plugin.tar");
  await mkdir(source);
  await promisify(execFile)("git", ["archive", "-o", archive, "HEAD"]);
  await promisify(execFile)("tar", ["xf", archive, "-C", source]);
  const provider = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: object, finish_reason: string | null) => {
      const data = {
        id: "reply",
        object: "chat.completion.chunk",
        model: "garden",
        choices: [{ index: 0, delta, finish_reason }],
      };
      response.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    chunk({ role: "assistant", content: "Green." }, null);
    chunk({}, "stop");
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    provider.close();
  });
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  const folder = join(home, ".copilot");
  const run = async (...args: string[]) =>
    (
      await promisify(execFile)("copilot", args, {
        cwd: home,
        timeout: 30000,
        env: {
          HOME: home,
          COPILOT_HOME: folder,
          PATH: process.env.PATH,
          TMPDIR: tmpdir(),
          COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
          COPILOT_MODEL: "garden",
          COPILOT_CLI_TELEMETRY_OPTOUT: "1",
        },
      })
    ).stdout;
  assert.match(await run("plugin", "install", source), /Installed 3 skills/);
  assert.match(
    await run("--log-level", "debug", "--no-auto-update", "-p", "Which color?"),
    /Green\./,
  );
  const logs = join(folder, "logs");
  const lines = (
    await Promise.all(
      (
        await readdir(logs)
      )
        .filter((name) => name.endsWith(".log"))
        .map((name) => readFile(join(logs, name), "utf8")),
    )
  )
    .join("\n")
    .split("\n");
  assert.ok(lines.some((line) => line.includes("Plugins loaded:") && line.includes(source)));
  assert.deepEqual(
    lines.filter(
      (line) =>
        line.includes("claude-hooks.ts") ||
        (line.includes("[ERROR]") && line.includes("grovememory")),
    ),
    [],
  );
});

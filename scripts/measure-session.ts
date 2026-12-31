/** Run after npm pack. Optionally pass the compiled CLI of another checkout. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";

const root = await mkdtemp(join(tmpdir(), "session-"));
try {
  const settings = join(root, "settings");
  const record = join(root, "record");
  const projects = join(root, "projects");
  await mkdir(join(projects, "kiln"), { recursive: true });
  await mkdir(settings);
  await connect(settings, "wheel", true);
  const rows = Array.from({ length: 20 }, (_, i) =>
    JSON.stringify({
      uuid: "row" + i,
      type: "user",
      sessionId: "wheel",
      origin: { kind: "human" },
      timestamp: new Date(Date.UTC(2031, 0, 1, 0, i)).toISOString(),
      message: { content: "Use blue glaze on piece " + i },
    }),
  );
  await writeFile(join(projects, "kiln/wheel.jsonl"), rows.join("\n") + "\n");
  await scanHistory({
    settings,
    record,
    roots: [projects],
    readers: 1,
    projects: { wheel: "kiln" },
  });
  const env = {
    HOME: root,
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: record,
    CLAUDE_CODE_SESSION_ID: "wheel",
  };
  const cli = process.argv[2] ?? "dist/src/grovememory.js";
  const run = (options: string[] = []) =>
    execFileSync(process.execPath, [...options, cli, "session", "past_typed"], {
      env,
      encoding: "utf8",
    });
  const times = Array.from({ length: 7 }, () => {
    const start = performance.now();
    const text = run();
    const elapsed = Math.round(performance.now() - start);
    assert.match(text, /Use blue glaze on piece 19/);
    return elapsed;
  });
  console.log("ms", times, "median", times.toSorted((a, b) => a - b)[3]);
  const profile = run([
    "--import",
    "data:text/javascript," +
      encodeURIComponent(`
    import {registerHooks} from "node:module";
    registerHooks({load(url,ctx,next){if(url.startsWith("file:"))console.log(url);return next(url,ctx)}});
  `),
  ]);
  const files = profile.split("\n").filter((line) => line.startsWith("file:"));
  console.log(
    files.length,
    "loads",
    files.filter((file) => file.includes("/groveindex/")).length,
    "under groveindex",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}

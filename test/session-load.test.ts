import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect } from "../src/connect.ts";

test("past_typed loads neither decision tools nor their transports and index", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await connect(root, "wheel", true);
  const profile = `
    import {registerHooks} from "node:module";
    registerHooks({load(url,ctx,next){if(url.startsWith("file:"))console.error(url);return next(url,ctx)}});
  `;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "data:text/javascript," + encodeURIComponent(profile),
      "src/grovememory.ts",
      "session",
      "past_typed",
    ],
    {
      encoding: "utf8",
      env: {
        HOME: root,
        CLAUDE_CODE_SESSION_ID: "wheel",
        GROVEMEMORY_CONFIG_DIR: root,
        GROVEMEMORY_DIR: join(root, "record"),
      },
    },
  );
  assert.match(result.stderr, /\/src\/past\.ts/);
  assert.deepEqual(
    result.stderr
      .split("\n")
      .filter((file) =>
        /\/(?:@clockgrove\/groveindex|@modelcontextprotocol|src\/(?:mcp|stdio|search|local-index|history-store|history-reader)\.ts)/.test(
          file,
        ),
      ),
    [],
  );
  assert.equal(result.status, 0, result.stderr.slice(-300));
});

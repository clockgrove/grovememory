import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scoreTexts } from "../../src/rerank-client.ts";
import { serveScores } from "../../src/rerank-service.ts";
import { batch } from "../helpers/extract-batch.ts";
import { fakeCard } from "../helpers/rerank.ts";

const run = (mode: string, home: string) =>
  execFileSync(process.execPath, [import.meta.filename, mode], {
    env: { ...process.env, HOME: home, NODE_OPTIONS: fakeCard("coreml") },
    encoding: "utf8",
  });
if (process.argv[2] === "client") {
  console.log(JSON.stringify(await scoreTexts("blue", ["glaze"])));
} else if (process.argv[2] === "feeder") {
  const root = process.env.HOME!;
  const stop = await serveScores();
  try {
    // A synchronous client holds the writer until the separate search finishes.
    // The listener must dispatch even while this thread cannot run callbacks.
    assert.deepEqual(await scoreTexts("blue", ["glaze"]), [1]);
    let answer = "";
    await batch(root, () => {
      answer = run("client", root);
    });
    assert.equal(answer.trim(), "[1]");
  } finally {
    await stop();
  }
} else {
  test("a warm scoring request finishes inside a held extract batch", async () => {
    await using root = await mkdtempDisposable(join(tmpdir(), "busy-"));
    const dir = join(root.path, ".grovememory");
    await mkdir(dir);
    await writeFile(join(dir, "rerank.json"), JSON.stringify({ pool: 30, provider: "coreml" }));
    run("feeder", root.path);
  });
}

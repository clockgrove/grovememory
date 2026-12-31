/** Measure a lookup with pending messages in a large history, without a model. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";

const root = await mkdtemp(join(tmpdir(), "past-history-"));
try {
  const record = join(root, "record");
  const settings = join(root, "settings");
  const logs = join(root, "projects");
  const env = { GROVEMEMORY_DIR: record, GROVEMEMORY_CONFIG_DIR: settings };
  await mkdir(settings);
  await mkdir(join(logs, "pots"), { recursive: true });
  await writeFile(join(settings, "feeder.json"), JSON.stringify({ since: "all" }));
  const rows = Array.from({ length: Number(process.argv[2] ?? 20000) }, (_, i) => {
    const typed = i % 10 === 0;
    const text = (i % 101 === 0 ? "porcelain " : "") + "glaze " + i + " " + "kiln ".repeat(195);
    return JSON.stringify({
      uuid: "u" + i,
      timestamp: new Date(Date.UTC(2031, 0, 1, 0, i)).toISOString(),
      sessionId: "kiln",
      origin: { kind: "human" },
      type: typed ? "user" : "assistant",
      message: { content: typed ? text : [{ type: "text", text }] },
    });
  });
  await writeFile(join(logs, "pots/kiln.jsonl"), rows.join("\n") + "\n");
  await scanHistory({ record, settings, roots: [logs], projects: {} });
  for (const [name, input] of [
    ["past_typed", {}],
    ["past_find", { query: "porcelain" }],
    ["past_find", { query: "glaze" }],
  ] as const) {
    for (const session of ["kiln", "fern"]) {
      const times = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        const result = await past(name, input, env, session);
        times.push(Math.round((performance.now() - start) * 10) / 10);
        assert.equal(result.isError, false, result.content[0]!.text);
        if (name === "past_find" || session === "kiln")
          assert.match(result.content[0]!.text, /glaze/);
      }
      console.log(name, input, session, times, "median ms", times.toSorted((a, b) => a - b)[2]);
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

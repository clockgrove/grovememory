/** Fresh CLI processes over one fixed history. Optional argument is the number of decision pairs. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, said } from "../test/helpers/items.ts";
import { testRedactor } from "../test/helpers/redactor.ts";

const root = await mkdtemp(join(tmpdir(), "past-speed-"));
try {
  const settings = join(root, "settings");
  const logs = join(root, "projects");
  const record = join(root, "record");
  for (const path of [settings, join(logs, "pots"), record]) await mkdir(path, { recursive: true });
  await connect(settings, "kiln", true);
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    JSON.stringify({
      uuid: "u1",
      timestamp: day(1),
      sessionId: "kiln",
      origin: { kind: "human" },
      type: "user",
      message: { content: "blue glaze" },
    }) + "\n",
  );
  await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" } });
  const memory = new MemoryRecord(new LocalFolder(record), testRedactor());
  const ready = new Ready(record);
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[2]!;
  for (const pairs of [0, Number(process.argv[2] ?? 5000)]) {
    for (let i = 0; i < pairs; i++) {
      for (const { receivedAt: _, ...item } of said("pot-" + i, 1, {
        text: "Use glaze " + i,
        applies: ["pots"],
      }))
        await memory.add(item);
    }
    await ready.make(memory);
    const times: number[] = [],
      hook: number[] = [];
    for (let n = 0; n < 5; n++) {
      const start = performance.now();
      const result = spawnSync(process.execPath, ["src/grovememory.ts", "session", "past_typed"], {
        encoding: "utf8",
        env: {
          ...process.env,
          GROVEMEMORY_DIR: record,
          GROVEMEMORY_CONFIG_DIR: settings,
          CLAUDE_CODE_SESSION_ID: "kiln",
        },
      });
      times.push(Math.round(performance.now() - start));
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /blue glaze/);
      const then = performance.now();
      assert.equal(ready.state(), "ready");
      assert.equal(ready.held(["leaves"])?.get("leaves")?.length, 0);
      hook.push(Number((performance.now() - then).toFixed(3)));
    }
    console.log(
      pairs * 2,
      "items, CLI ms",
      times,
      median(times),
      "hook lookup ms",
      hook,
      median(hook),
    );
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

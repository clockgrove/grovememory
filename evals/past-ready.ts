/** Fresh CLI processes over one fixed history. Optional argument is the number of decision pairs. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { Ready } from "../src/ready.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day, said } from "../test/helpers/items.ts";
import { testRedactor } from "../test/helpers/redactor.ts";

if (process.argv[2] === "lookup") {
  const start = performance.now();
  const answer = await past("past_typed", {}, process.env, "kiln");
  const elapsed = performance.now() - start;
  assert.equal(answer.isError, false);
  assert.match(answer.content[0]!.text, /blue glaze/);
  console.log(elapsed.toFixed(2));
  process.exit(0);
}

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
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[2]!;
  const cases = [0, Number(process.argv[2] ?? 5000)].map((pairs) => ({
    pairs,
    folder: pairs ? record : join(root, "empty"),
    times: new Array<number>(),
    lookup: new Array<number>(),
    hook: new Array<number>(),
  }));
  for (const { pairs, folder } of cases) {
    await mkdir(folder, { recursive: true });
    await scanHistory({ roots: [logs], settings, record: folder, projects: { kiln: "pots" } });
    const memory = new MemoryRecord(new LocalFolder(folder), testRedactor());
    for (let i = 0; i < pairs; i++) {
      for (const { receivedAt: _, ...item } of said("pot-" + i, 1, {
        text: "Use glaze " + i,
        applies: ["pots"],
      }))
        await memory.add(item);
    }
    await new Ready(folder).make(memory);
  }
  for (let n = 0; n < 5; n++) {
    for (const { folder, times, lookup, hook } of n % 2 ? cases.toReversed() : cases) {
      const ready = new Ready(folder);
      const run = (args: string[]) => {
        const result = spawnSync(process.execPath, args, {
          encoding: "utf8",
          env: {
            ...process.env,
            GROVEMEMORY_DIR: folder,
            GROVEMEMORY_CONFIG_DIR: settings,
            CLAUDE_CODE_SESSION_ID: "kiln",
          },
        });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
      };
      const start = performance.now();
      assert.match(run(["src/grovememory.ts", "session", "past_typed"]), /blue glaze/);
      times.push(Math.round(performance.now() - start));
      lookup.push(Number(run([import.meta.filename, "lookup"])));
      const then = performance.now();
      assert.equal(ready.state(), "ready");
      assert.equal(ready.held(["leaves"])?.get("leaves")?.length, 0);
      hook.push(Number((performance.now() - then).toFixed(3)));
    }
  }
  for (const { pairs, times, lookup, hook } of cases)
    console.log(
      pairs * 2,
      "items, CLI ms",
      times,
      median(times),
      "lookup ms",
      lookup,
      median(lookup),
      "hook lookup ms",
      hook,
      median(hook),
    );
} finally {
  await rm(root, { recursive: true, force: true });
}

/** Fresh CLI processes over one fixed history. Optional argument is the number of messages (two have no decision). */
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
import { day, does } from "../test/helpers/items.ts";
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
  const cases = [0, Number(process.argv[2] ?? 3334)].map((messages) => ({
    messages,
    folder: messages ? record : join(root, "empty"),
    times: [] as number[],
    lookup: [] as number[],
    hook: [] as number[],
  }));
  for (const { messages, folder } of cases) {
    await mkdir(folder, { recursive: true });
    await scanHistory({ roots: [logs], settings, record: folder, projects: { kiln: "pots" } });
    const memory = new MemoryRecord(new LocalFolder(folder), testRedactor());
    for (let i = 0; i < messages; i++) {
      const message = "pot-" + i;
      const text = "Use glaze " + i;
      const saidAt = day((i % 5) + 1);
      await memory.add({ id: message, kind: "message", session: "kiln", saidAt, text });
      const decision = {
        words: text,
        applies: ["pots"],
        holdsBack: false,
        lasts: "standing" as const,
        ...(i % 5 === 4 ? does("replaces", "pot-" + (i - 1) + "-d1", "yes") : { does: [] }),
      };
      const decided = i < messages - 2;
      await memory.add({
        id: message + "-r",
        kind: "reading",
        message,
        saidAt,
        text: "",
        by: "reader",
        decisions: decided ? [{ sentence: text, ...decision }] : [],
      });
      if (decided)
        await memory.add({
          id: message + "-d1",
          kind: "decision",
          message,
          saidAt,
          text,
          ...decision,
        });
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
  for (const { messages, times, lookup, hook } of cases)
    console.log(
      messages * 2 + Math.max(0, messages - 2),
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

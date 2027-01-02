/** Compare socket latency at rest and during history ingestion. Only the accelerator is simulated. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { connect } from "../src/connect.ts";
import { scanHistory } from "../src/history-store.ts";
import { scoreTexts } from "../src/rerank-client.ts";
import { serveScores } from "../src/rerank-service.ts";
import { day } from "../test/helpers/items.ts";
import { fakeCard } from "../test/helpers/rerank.ts";

if (process.send) {
  const root = process.env.HOME!;
  const stop = await serveScores(join(root, "run", "score"));
  process.send("ready");
  await once(process, "message");
  const start = performance.now();
  await scanHistory({
    roots: [join(root, "logs")],
    record: join(root, "record"),
    settings: join(root, "settings"),
    projects: { kiln: "pots" },
  });
  process.send(performance.now() - start);
  await once(process, "disconnect");
  await stop();
} else {
  const root = await mkdtemp(join(tmpdir(), "scoring-"));
  try {
    for (const dir of [".grovememory", "logs/pots", "settings", "record"])
      await mkdir(join(root, dir), { recursive: true });
    await writeFile(
      join(root, ".grovememory/rerank.json"),
      JSON.stringify({ provider: "coreml", pool: 30 }),
    );
    await connect(join(root, "settings"), "kiln", true);
    await writeFile(
      join(root, "logs/pots/kiln.jsonl"),
      Array.from(
        { length: 10000 },
        (_, i) =>
          JSON.stringify({
            uuid: "u" + i,
            timestamp: day(1),
            sessionId: "kiln",
            origin: { kind: "human" },
            type: "user",
            message: { content: "blue glaze " + i },
          }) + "\n",
      ).join(""),
    );
    const child = fork(import.meta.filename, [], {
      env: { ...process.env, HOME: root, NODE_OPTIONS: fakeCard("coreml") },
    });
    const closed = once(child, "exit");
    try {
      await Promise.race([
        once(child, "message"),
        closed.then(() => {
          throw Error("Service ended");
        }),
      ]);
      const score = async () => {
        const start = performance.now();
        assert.deepEqual(
          await scoreTexts("blue", ["glaze"], () =>
            createConnection({ path: join(root, "run", "score") }),
          ),
          [1],
        );
        return performance.now() - start;
      };
      await score();
      for (const busy of [false, true]) {
        let done = false;
        if (busy) {
          child.once("message", (ms) => {
            console.log("fill ms", ms);
            done = true;
          });
          child.send("fill");
        }
        const times = [];
        while (busy ? !done : times.length < 50) {
          times.push(await score());
          await wait(5);
        }
        times.sort((a, b) => a - b);
        console.log({
          busy,
          count: times.length,
          median: times[Math.floor(times.length / 2)],
          p99: times[Math.floor(times.length * 0.99)],
          max: times.at(-1),
        });
      }
    } finally {
      if (child.connected) child.disconnect();
      await closed;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

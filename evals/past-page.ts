/** Compare complete search and session responses over the same scanned history. */
import assert from "node:assert/strict";
import { servePast } from "../src/past-page.ts";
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
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[2]!;
  const cases = [0, Number(process.argv[2] ?? 5000)].map((pairs) => ({
    pairs,
    folder: pairs ? record : join(root, "empty"),
    search: [] as number[],
    open: [] as number[],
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
    for (const sample of n % 2 ? cases.toReversed() : cases) {
      const { server, url } = await servePast({
        GROVEMEMORY_DIR: sample.folder,
        GROVEMEMORY_CONFIG_DIR: settings,
        GROVEMEMORY_TIME_ZONE: "UTC",
      });
      try {
        for (const action of ["search", "open"] as const) {
          const start = performance.now();
          const response = await fetch(url, {
            method: "POST",
            headers: { Origin: new URL(url).origin },
            body: action === "search" ? "query=glaze" : "entry=1",
          });
          const html = await response.text();
          sample[action].push(Number((performance.now() - start).toFixed(2)));
          assert.equal(response.status, 200);
          assert.match(html, /blue glaze/);
          assert.match(html, action === "search" ? /Person typed/ : /id="selected"/);
        }
      } finally {
        server.close();
      }
    }
  }
  for (const { pairs, search, open } of cases)
    console.log({ items: pairs * 2, search, open, medianMs: [median(search), median(open)] });
} finally {
  await rm(root, { recursive: true, force: true });
}

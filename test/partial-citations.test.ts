import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { noteShown } from "../src/dream.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";

test("a partial citation scan counts unchanged logs when their folder returns", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "citations-"));
  t.after(() => rm(dir, { recursive: true }));
  const usage = new Usage(new LocalFolder(join(dir, "usage")), "feeder");
  const other = join(dir, "other");
  const roots = [join(dir, "home"), other];
  const away = join(dir, "away");
  for (const [index, root] of roots.entries()) {
    const session = `session-${index}`;
    const call = `toolu_${session}`;
    await usage.add({
      kind: "served",
      tool: "what_holds",
      session,
      call,
      decisions: ["open"],
      others: [],
      ms: 1,
      characters: 1,
      at: "2021-01-01T00:00:00.000Z",
    });
    await mkdir(root);
    const row = {
      type: "assistant",
      sessionId: session,
      timestamp: "2021-01-02T00:00:00.000Z",
      message: {
        content: [
          { type: "tool_use", id: call },
          { type: "text", text: "By open." },
        ],
      },
    };
    await writeFile(join(root, session + ".jsonl"), JSON.stringify(row) + "\n");
  }
  const scan = async () => {
    await noteShown(usage, [], { roots }, "UTC");
    const { events } = await usage.events();
    return {
      citations: events.flatMap((e) => (e.kind === "cited" ? [e.session] : [])).sort(),
      checkpoints: events.filter((e) => e.kind === "health" && e.citedTo).length,
    };
  };
  await rename(other, away);
  const partial = await scan();
  await rename(away, other);
  const complete = await scan();
  assert.deepEqual(partial, { citations: ["session-0"], checkpoints: 0 });
  assert.deepEqual(complete, { citations: ["session-0", "session-1"], checkpoints: 1 });
});

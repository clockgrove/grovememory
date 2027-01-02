import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import { openRecord } from "../src/open.ts";
import { day, readingOf } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("the skill's other commands run on an invented record and local history", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "skill-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, "record");
  const env = { HOME: cwd, GROVEMEMORY_DIR: folder };
  const record = openRecord(env, testRedactor());
  const text = "Check the gate.";
  await record.add({ kind: "message", id: "m1", session: "orchard", saidAt: day(1), text });
  for (const { receivedAt: _, ...item } of readingOf("m1")) await record.add(item);

  const logs = join(cwd, ".claude/projects");
  await mkdir(join(logs, "kiln"), { recursive: true });
  await writeFile(
    join(logs, "kiln/orchard.jsonl"),
    JSON.stringify({
      type: "user",
      uuid: "u1",
      timestamp: day(1),
      sessionId: "orchard",
      origin: { kind: "human" },
      message: { content: text },
    }) + "\n",
  );
  await scanHistory({
    roots: [logs],
    settings: join(cwd, "settings"),
    record: folder,
    projects: { orchard: "kiln" },
  });

  const guide = await readFile("skills/grovememory/reference.md", "utf8");
  const examples = [...guide.matchAll(/`grovememory ([^`\n]+)`/g)]
    .map((match) => match[1]!)
    .filter((line) => !line.startsWith("session "));
  const cli = resolve("src/grovememory.ts");
  function args(name: string) {
    const matches = examples.filter((words) => words === name || words.startsWith(name + " "));
    assert.equal(matches.length, 1, name);
    return [cli, ...matches[0]!.split(" ")];
  }
  const run = (name: string) =>
    execFileSync(process.execPath, args(name), { cwd, env, encoding: "utf8" });
  assert.match(run("--help"), /erase/);
  assert.match(run("before"), /--sample/);
  assert.match(run("status"), /Better ordering: off/);
  assert.equal(JSON.parse(run("daily")).day, "2031-04-02");
  assert.match(run("export"), /Wrote 0 records to orchard-decisions/);
  const page = spawn(process.execPath, args("past-page"), { cwd, env });
  const closed = once(page, "close");
  try {
    const [line] = await Promise.race([once(page.stdout, "data"), closed]);
    assert.match(String(line), /^http:\/\/127\.0\.0\.1:/);
  } finally {
    page.kill();
    await closed;
  }
  assert.match(run("erase --history"), /Removed 1 local history entries/);
  assert.deepEqual(JSON.parse(run("reread")).messages, ["m1"]);
  assert.match(run("erase m1"), /Erased here for good: 2 items/);
  assert.deepEqual(await record.erased(), ["m1", "m1-r"]);
});

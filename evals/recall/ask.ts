/**
 * recall-eval for past_find: one search for each question. docs/benchmark.md has the whole run, and
 * recall.py writes the logs before it and scores the replies after it.
 *
 * ask.ts fill | plain | card
 */
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../results/recall");
const settings = {
  GROVEMEMORY_CONFIG_DIR: join(root, "settings"),
  GROVEMEMORY_DIR: join(root, "record"),
  GROVEMEMORY_TIME_ZONE: "UTC",
  HOME: root,
  PATH: process.env.PATH,
};

async function fill() {
  const { scanHistory } = await import("../../src/history-store.ts");
  for (const old of ["settings", "record", "record.sessions"])
    await rm(join(root, old), { recursive: true, force: true });
  await mkdir(join(root, "settings"), { mode: 0o700 });
  writeFileSync(join(root, "settings/feeder.json"), JSON.stringify({ searchOnly: true }));
  await scanHistory({
    roots: [join(root, "projects")],
    settings: join(root, "settings"),
    record: join(root, "record"),
    decisionsSince: false,
    readers: 4,
  });
}

/** With `card`, the service of this computer's own installation orders the results. */
async function ask(run: string) {
  if (run === "plain") process.env.HOME = root; // an empty home has better ordering off
  const { rerankPool } = await import("../../src/rerank-config.ts");
  const { scoreTexts } = await import("../../src/rerank-client.ts");
  const { past } = await import("../../src/past.ts");
  const warm = async () =>
    (await scoreTexts("warm", ["warm"])) ?? (await scoreTexts("warm", ["warm"]));
  if (run === "card" && !(rerankPool() && (await warm())))
    throw new Error("Better ordering is off. Turn it on with: grovememory rerank on");

  const replies = [];
  for (const line of readFileSync(join(root, "questions.jsonl"), "utf8").trim().split("\n")) {
    const { id, question } = JSON.parse(line);
    const from = performance.now();
    const { content } = await past("past_find", { query: question }, settings);
    const ms = performance.now() - from;
    const text = content[0]!.text.replace(/^The history service is not running.*\n/m, "");
    replies.push({ id, text, ms });
  }
  const lines = replies.map((reply) => `${JSON.stringify(reply)}\n`).join("");
  writeFileSync(join(root, `${run}.jsonl`), lines);
  console.log(replies.length, "asked");
}

const step = process.argv[2];
if (step === "fill") await fill();
else if (step === "plain" || step === "card") await ask(step);
else console.log("ask.ts fill | plain | card");

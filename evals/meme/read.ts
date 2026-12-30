/**
 * One conversation of the MEME benchmark: reads it into a record in memory, with the clock of the
 * conversation, and saves what the tools say to each question. `docs/benchmark.md` has the whole run.
 *
 * `node evals/meme/read.ts <in.json> <out.json> <most dollars>`
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { dream, stepsOf } from "../../src/dream.ts";
import { createServer } from "../../src/mcp.ts";
import { Meter } from "../../src/meter.ts";
import { openModels } from "../../src/models.ts";
import { openSearch } from "../../src/search.ts";
import { memoryRecord } from "../measure.ts";

type Said = { id: string; saidAt: string; session: string; project: string; text: string };
type Conversation = {
  messages: (Said & { answering?: string })[];
  stages: { upTo: number; at: string; questions: string[] }[];
};

const [input, output, most] = process.argv.slice(2);
if (!input || !output || !most) throw new Error("read.ts <in.json> <out.json> <most dollars>");
const { messages, stages }: Conversation = JSON.parse(await readFile(input, "utf8"));

// The time runs on from the moment of each message and each question.
const RealDate = Date;
let shift = 0;
const setClock = (at: string) => {
  shift = RealDate.parse(at) - RealDate.now();
};
globalThis.Date = new Proxy(RealDate, {
  construct: (target, given) =>
    Reflect.construct(target, given.length ? given : [target.now() + shift]),
  get: (target, key) =>
    key === "now" ? () => target.now() + shift : Reflect.get(target, key, target),
});

const env = { ...process.env, GROVEMEMORY_TIME_ZONE: "UTC", GROVEMEMORY_JUDGE: "off" };
const index = await mkdtemp(join(tmpdir(), "grovememory-meme-"));
const search = await openSearch({ ...env, GROVEMEMORY_INDEX_DIR: index });
const started = performance.now();
try {
  const record = memoryRecord();
  const meter = new Meter(Number(most));
  const models = meter.counted(await openModels(env, fetch, meter.spent));
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, search }).connect(far);
  const client = new Client({ name: "meme", version: "1" });
  await client.connect(near);
  const call = async (name: string, args: Record<string, unknown>) => {
    const { content, isError } = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 1_800_000,
    });
    const text = (content as { text: string }[]).map((part) => part.text).join("\n");
    if (isError) throw new Error(text);
    return text;
  };

  const answers: { holds: string; found: string[] }[] = [];
  let added = 0;
  for (const { upTo, at, questions } of stages) {
    for (const message of messages.slice(added, upTo)) {
      setClock(message.saidAt);
      await record.add({ ...message, kind: "message" });
    }
    added = upTo;
    setClock(at);
    const repositories = new Map();
    const steps = stepsOf({ record, search, models, messages: [], repositories, env });
    const { report, error } = await dream(steps, record, meter);
    if (error || report.stopped) throw error ?? new Error(report.stopped);

    const pages: string[] = [];
    for (let args: Record<string, unknown> | undefined = {}; args; ) {
      const page = await call("what_holds", args);
      pages.push(page);
      const next = /^NOT COMPLETE\. Next page: call again with (.*)$/m.exec(page)?.[1];
      args = next ? JSON.parse(next) : undefined;
    }
    const found: string[] = [];
    for (const query of questions) found.push(await call("search_memory", { query }));
    answers.push({ holds: pages.join("\n\n"), found });
  }
  const seconds = (performance.now() - started) / 1000;
  await writeFile(output, JSON.stringify({ stages: answers, usd: meter.total, seconds }));
  console.log(`$${meter.total.toFixed(3)} ${seconds.toFixed(0)} s`);
} finally {
  await search.close();
  await rm(index, { recursive: true, force: true });
}

/** Read only the messages the owner names. Nothing in the feeder schedules this. */
import { parseArgs } from "node:util";
import { writeDecisions } from "./decide.ts";
import { above0, dream, estimate, type Step } from "./dream.ts";
import { createHash } from "node:crypto";
import { notMine } from "./not-mine.ts";
import { isLive, SCRIPT, scriptMessages } from "./readings.ts";
import { Meter } from "./meter.ts";
import { openModels } from "./models.ts";
import { nameModels } from "./names.ts";
import { openRecord, openRedactor } from "./open.ts";
import { readersOf, WORDING } from "./read-message.ts";
import type { MemoryRecord } from "./record.ts";
import { type MemorySearch, openSearch } from "./search.ts";
import { inOrder } from "./order.ts";

export async function reread(
  args: string[],
  provided?: MemoryRecord,
  print: (data: object) => void = (data) => console.log(JSON.stringify(data, null, 2)),
  modelsFor = openModels,
  searchFor: () => Promise<MemorySearch> = openSearch,
) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { apply: { type: "boolean" }, "max-usd": { type: "string" } },
  });
  const wanted = new Set(positionals);
  if (!wanted.size) {
    const message = "Name at least one message to read again.";
    if (!import.meta.main) throw new Error(message);
    console.error(message);
    process.exit(1);
  }
  const limit = above0("max-usd", values["max-usd"]);
  const source = provided ?? openRecord();
  const items = await source.items();
  const scripted = await notMine();
  const excluded = scriptMessages(items);
  const read = new Set(
    items.flatMap((one) =>
      one.kind === "reading" && !one.after && !isLive(one) ? [one.message] : [],
    ),
  );
  const selected: string[] = [];
  const scripts: string[] = [];
  for (const one of items.filter((one) => one.kind === "message").sort(inOrder)) {
    if (!wanted.has(one.id)) continue;
    if (excluded.has(one.id) || scripted(one.text)) scripts.push(one.id);
    else if (read.has(one.id)) selected.push(one.id);
  }
  if (selected.length + scripts.length !== wanted.size)
    throw new Error(
      "Each id must name an already-read message. Wait for live messages to be read in time order.",
    );
  if (scripts.length) {
    print({ scripts, estimatedUsd: 0 });
    if (values.apply) {
      await source.finishErasing();
      try {
        for (const message of scripts) {
          if (excluded.has(message)) continue;
          const hash = createHash("sha256").update(message).digest("hex");
          await source.add({
            id: `not-mine-${hash.slice(0, 32)}`,
            kind: "reading",
            message,
            by: SCRIPT,
            decisions: [],
            text: "",
            saidAt: new Date().toISOString(),
          });
        }
      } finally {
        await source.finishChanges();
      }
    }
    if (!selected.length) return;
  }
  const readers = readersOf();
  const meter = new Meter(limit);
  let remaining = selected.length;
  const step: Step = {
    name: "decisions",
    of: "messages",
    models: [...Object.values(readers), ...Object.values(nameModels())],
    waiting: () => remaining,
    async run(progress) {
      const search = await searchFor();
      try {
        await writeDecisions(record, search, models, { readers, progress, selected });
      } finally {
        remaining -= progress.did;
        await search.close();
      }
    },
  };
  // A finder-only run can cost much less and says nothing about a new writer.
  const past = items
    .filter((one) => one.kind === "spending")
    .filter((one) => one.step === step.name);
  const comparable = past.filter((one) =>
    one.models.some((charge) => charge.model === readers.writer),
  );
  const { usd } = estimate([step], comparable);
  const history = [...new Set(past.flatMap((one) => one.models.map((charge) => charge.model)))];
  print({
    messages: selected,
    writer: readers.writer,
    wording: WORDING,
    estimatedUsd: usd,
    ...(usd === null && {
      reason:
        "No comparable charges for this writer. Past costs with other readers are only a guide.",
      pastCostUsd: estimate([{ ...step, models: history }], past).usd,
    }),
    ...(limit !== undefined && { maxUsd: limit }),
  });
  if (!values.apply) return;
  const models = meter.counted(await modelsFor(process.env, fetch, meter.spent));
  const record = provided ?? openRecord(process.env, openRedactor(process.env, models));
  await record.finishErasing();
  const result = await dream([step], record, meter);
  print(result.report);
  if ("error" in result) throw result.error;
  if (result.report.stopped) throw new Error(result.report.stopped);
}

if (import.meta.main) await reread(process.argv.slice(2));

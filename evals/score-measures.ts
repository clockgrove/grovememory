/**
 * `node evals/score-measures.ts [--practice]` runs the invented cases of `evals/practice.ts` through the
 * measures of `src/daily.ts` and `src/before.ts`, and prints how often each is right and what that cost. It asks the
 * models. With `--practice` it leaves out what is for the check alone; of that it prints only numbers.
 */
import { writeWhole } from "../src/whole-file.ts";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { judgeSessions } from "../src/acted.ts";
import { LocalFolder } from "../src/storage.ts";
import { judge } from "../src/past-judge.ts";
import { dueIn, batchFor } from "../src/before.ts";
import { type Daily, judgedIn, summarizer } from "../src/daily.ts";
import type { Item } from "../src/items.ts";
import { measureNow, rate } from "./measure.ts";
import { Meter } from "../src/meter.ts";
import { type Models, openModels } from "../src/models.ts";
import { citedIn } from "../src/citations.ts";
import { CORRECTED, COUNTED, CROSSED } from "./practice.ts";
import type { MemorySearch } from "../src/search.ts";
import { Event, type NewEvent, Usage } from "../src/usage.ts";
import { forEach } from "../src/workers.ts";

const at = (day: number, minutes: number) =>
  new Date(Date.UTC(2031, 3, day, 8, minutes)).toISOString();
const later = { receivedAt: "2031-06-01T00:00:00.000Z" };
const event = (one: NewEvent) => Event.parse({ v: 1, source: "feeder", ...one });

/** The cases that are so, by the same names as those that were counted. */
interface Result {
  so: Set<string>;
  /** How many cases there are, with those that are not so. */
  of: number;
  counted: Set<string>;
  unsure: Set<string>;
  differed: number;
}

/** The messages of a session, an hour apart, each a minute after what it answers. */
const turnsOf = (session: string, project: string, turns: [string | undefined, string][]): Item[] =>
  turns.map(([answering, text], n) => ({
    ...{ ...later, id: `${session}-m${n + 1}`, kind: "message", session, project, text },
    ...{ saidAt: at(2, 60 * n + 1), ...(answering && { answering, answeringAt: at(2, 60 * n) }) },
  }));

const correctedCases = CORRECTED.map(({ given, turns, against, isNew }, n) => {
  const session = `s${n + 1}`;
  const decisions = given.flatMap((text, d): Item[] => {
    const [id, saidAt, message] = [`${session}-d${d + 1}`, at(1, d), `${session}-said${d + 1}`];
    return [
      { ...later, id: message, kind: "message", saidAt, session: `${session}-before`, text },
      {
        ...{ ...later, id, kind: "decision", saidAt, message, text, words: text },
        ...{ lasts: "standing", holdsBack: false, applies: "unknown", does: [] },
      },
    ];
  });
  return {
    ...{ isNew, items: [...decisions, ...turnsOf(session, "work", turns)] },
    so: Object.keys(against).map((turn) => `${session}-m${turn}`),
    of: turns.filter(([answering]) => answering).length,
  };
});

/** Use the assistant turns following each delivery as the invented extract. */
async function othersWork(models: Models, isNew: boolean): Promise<Result> {
  const result: Result = {
    so: new Set(),
    of: 0,
    counted: new Set(),
    unsure: new Set(),
    differed: 0,
  };
  const folder = await mkdtemp(join(tmpdir(), "others-"));
  try {
    for (const [n, { project, turns, told, isNew: held }] of CROSSED.entries()) {
      if (!!held !== isNew) continue;
      const session = "s" + (n + 1);
      const usage = new Usage(new LocalFolder(join(folder, session)), "feeder");
      const items = turnsOf(session, project, turns);
      const afters = [...new Set(told.map((m) => m.after))].sort((a, b) => a - b);
      for (const [t, { after, answered, words, isDone }] of told.entries()) {
        const id = session + "-o" + (t + 1);
        if (isDone) result.so.add(id);
        result.of++;
        items.push({
          ...later,
          kind: "message",
          id,
          session: session + "-other",
          saidAt: at(1, t),
          text: words,
          answering: answered,
        });
        await usage.add({
          kind: "told",
          session,
          on: "PostToolBatch",
          at: at(2, 60 * after - 30),
          messages: [id],
          characters: 1,
          left: 0,
        });
      }
      for (const [i, after] of afters.entries()) {
        const end = afters[i + 1] ?? turns.length;
        const text = turns
          .slice(after, end)
          .map(([reply]) => reply)
          .join("\n");
        items.push({
          ...later,
          kind: "extract",
          session,
          id: session + "-work" + i,
          saidAt: at(2, 60 * after),
          until: at(2, 60 * (end - 1)),
          messages: [],
          decisions: [],
          text,
        });
      }
      await judgeSessions(usage, items, models, { now: at(9, 0) });
      const { othersWork } = summarizer(await usage.events(), items, "UTC")(at(2, 0).slice(0, 10));
      if (othersWork.of !== told.length) throw new Error("Incomplete reading");
      for (const { message } of othersWork.cases) result.counted.add(message);
      for (const { message } of othersWork.unsure) result.unsure.add(message);
      result.differed += othersWork.differed;
    }
    return result;
  } finally {
    await rm(folder, { recursive: true });
  }
}

/** Finds all it may, so that this shows what the judges make of it and not what is found. */
const all: MemorySearch = {
  search: async (items, _, { keep = () => true } = {}) =>
    items.flatMap((item) =>
      item.kind === "decision" && keep(item.id) ? [{ item, standings: [] }] : [],
    ),
  close: async () => {},
};

/** The same cases, as if those sessions had been told nothing. */
async function judgedBefore(models: Models, cases: typeof correctedCases): Promise<Result> {
  const events: Extract<Event, { kind: "against" }>[] = [];
  await forEach(cases, 8, async ({ items }) => {
    for (const due of dueIn(items, [], new Set(items.map(({ id }) => id))))
      for (const one of await judge(models, await batchFor(due, items, all))) {
        const made = event({ at: later.receivedAt, ...one });
        if (made.kind === "against") events.push(made);
      }
  });
  const { cases: yes, unsure, differed } = judgedIn(events);
  const ids = (some: typeof yes) => new Set(some.map(({ message }) => message));
  return {
    ...{ so: new Set(cases.flatMap(({ so }) => so)), of: cases.reduce((n, { of }) => n + of, 0) },
    ...{ counted: ids(yes), unsure: ids(unsure), differed },
  };
}

/** Reads the history with the memory's own readers, and counts what sessions did after it. */
async function counted(): Promise<{ results: [string, Result][]; usd: number }> {
  const { messages, served, wrote, repeated, over, used } = COUNTED;
  const hours = new Map<number, number>();
  const { items, report } = await measureNow(
    messages.map(({ day, ...message }) => {
      const n = hours.get(day) ?? 0;
      hours.set(day, n + 1);
      return { ...message, saidAt: at(day, n * 10), project: message.session.replace(/-\d+$/, "") };
    }),
  );
  const from = (id: string) =>
    items.flatMap((one) => (one.kind === "decision" && one.message === id ? [one.id] : []));
  const messageOf = (id: string | undefined) => {
    const one = items.find((item) => item.id === id);
    return one?.kind === "decision" ? one.message : "";
  };
  const events = served.map(({ day, session, from: some }, n) =>
    event({
      ...{ at: at(day, 240), kind: "served", tool: "what_holds", session, call: `call-${n}` },
      ...{ decisions: some.flatMap(from), others: [], ms: 1, characters: 1 },
    }),
  );
  const folder = await mkdtemp(join(tmpdir(), "score-"));
  try {
    for (const [n, { day, session }] of served.entries()) {
      const words = wrote.find((one) => one.day === day && one.session === session)?.text ?? "";
      const text = words.replace(/\{([\w-]+)\}/g, (_, id) => from(id)[0] ?? "");
      const rows = [
        [{ type: "tool_use", id: `call-${n}`, name: "what_holds", input: {} }],
        [{ type: "text", text }],
      ].map((content, m) => ({
        ...{ type: "assistant", uuid: `${n}-${m}`, sessionId: session, isSidechain: false },
        ...{ timestamp: at(day, 239 + 60 * m), message: { content } },
      }));
      const path = join(folder, `${n}.jsonl`);
      await writeWhole(path, rows.map((row) => JSON.stringify(row)).join("\n"), { mode: 0o666 });
      await utimes(path, new Date(at(30, 0)), new Date(at(30, 0)));
    }
    const given = events.filter((one) => one.kind === "served");
    const all = [...events, ...(await citedIn([folder], given, items)).map(event)];
    const summary = summarizer({ events: all, damaged: [] }, items, "UTC");
    const days = [1, 2, 3, 4, 5, 6, 7].map((day): [number, Daily] => [
      day,
      summary(at(day, 0).slice(0, 10)),
    ]);
    const result = (so: string[], of: number, counted: string[]): Result => ({
      ...{ so: new Set(so), of, counted: new Set(counted), unsure: new Set(), differed: 0 },
    });
    const times = served.reduce((sum, one) => sum + one.from.length, 0);
    return {
      usd: report.usd,
      results: [
        [
          "repeated",
          result(
            repeated,
            messages.length,
            days.flatMap(([, one]) => one.repeated.cases.map(({ message }) => message)),
          ),
        ],
        [
          "toldAfterOver",
          result(
            over.map(([day, id]) => `${day} ${id}`),
            times,
            days.flatMap(([day, one]) =>
              one.toldAfterOver.cases.map(({ decision }) => `${day} ${messageOf(decision)}`),
            ),
          ),
        ],
        [
          "used",
          result(
            used.map(([session, id]) => `${session} ${id}`),
            times,
            days.flatMap(([, one]) =>
              one.used.cases.map(({ session, decision }) => `${session} ${messageOf(decision)}`),
            ),
          ),
        ],
      ],
    };
  } finally {
    await rm(folder, { recursive: true });
  }
}

function print(name: string, { so, of, counted, unsure, differed }: Result, isShown: boolean) {
  const [right, wrong] = [so.intersection(counted), counted.difference(so)];
  console.log(`${name}: ${of} cases`);
  console.log(`  counted, of those that are so: ${rate([right.size, so.size])}`);
  console.log(`  counted, of those that are not: ${rate([wrong.size, of - so.size])}`);
  console.log(`  unsure ${unsure.size}, the two judges differed on ${differed}`);
  if (!isShown) return;
  const missed = so.difference(counted);
  if (missed.size) console.log(`  missed: ${[...missed].join(", ")}`);
  if (wrong.size) console.log(`  counted wrongly: ${[...wrong].join(", ")}`);
  if (unsure.size) console.log(`  unsure: ${[...unsure].join(", ")}`);
}

const { values } = parseArgs({ options: { practice: { type: "boolean" } } });
const meter = new Meter(1);
const models = meter.counted(await openModels(process.env, fetch, meter.spent));
for (const isNew of values.practice ? [false] : [false, true]) {
  const mine = (cases: typeof correctedCases) => cases.filter((one) => !one.isNew === !isNew);
  const of = isNew ? "for the check alone" : "practice";
  print(`othersWork, ${of}`, await othersWork(models, isNew), !isNew);
  print(`against, ${of}`, await judgedBefore(models, mine(correctedCases)), !isNew);
}
console.log(`The judges cost $${meter.total.toFixed(4)}`);
if (!values.practice) {
  const { results, usd } = await counted();
  for (const [name, result] of results) print(name, result, true);
  console.log(`Reading the history cost $${usd.toFixed(4)}`);
}

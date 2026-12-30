/** node --expose-gc scripts/record-heap.ts */
import assert from "node:assert/strict";
import { Checker } from "../src/check.ts";
import { toMarkdown, type Item } from "../src/items.ts";
import { ServedRecord } from "../src/served-record.ts";
import type { Storage } from "../src/storage.ts";

const id = (n: number) => String(n).padStart(36, "0");

function invented(n: number): Item {
  const group = Math.floor(n / 4);
  const message = id(group * 4);
  const decision = id(group * 4 + 2);
  const time = new Date(Date.UTC(2031, 0, 1) + n).toISOString();
  const common = { id: id(n), saidAt: time, receivedAt: time, text: "" };
  const words = `Use the north gate for delivery ${group} until the bridge opens.`;
  const sentence = `Delivery ${group} goes through the north gate.`;
  const choice = {
    words,
    lasts: "until" as const,
    until: "The bridge opens",
    holdsBack: false,
    applies: ["harbor"],
    does: [],
  };
  const by = "reader-one/reader-two/v1";
  switch (n % 4) {
    case 0:
      return {
        ...common,
        kind: "message",
        session: `trip-${group}`,
        project: "harbor",
        title: "Arranging deliveries while the bridge is closed",
        answering: `The crew’s notice says “Road closed from Monday”. We can send delivery ${group} over the ridge or take the longer route along the coast. Which way should the drivers go? We can change the dispatch sheet and let them know before the first trip.`,
        answeringAt: time,
        agent: "planner",
        model: "planner-one",
        text: `The old road is closed for repairs this week — we need a detour. ${words} Please tell the drivers before they leave.`,
      };
    case 1:
      return { ...common, kind: "reading", message, by, decisions: [{ ...choice, sentence }] };
    case 2:
      return { ...common, kind: "decision", message, ...choice, text: sentence };
    default:
      return {
        ...common,
        kind: "evidence",
        until: message,
        by,
        shows: [
          {
            decision,
            became: "open",
            checked: [
              {
                judge: { name: "reader-two", family: "second", version: "2031-01-01" },
                answer: "yes",
              },
            ],
          },
        ],
      };
  }
}

// Generate each file on demand so no second copy of the Markdown survives collection.
async function load(count: number) {
  const readonly = async (): Promise<never> => {
    throw new Error("Read only");
  };
  const files: Storage = {
    create: readonly,
    replace: readonly,
    append: readonly,
    remove: readonly,
    list: async (folder) =>
      folder === "items"
        ? Array.from({ length: count }, (_, n) => `items/2031-01-01/${id(n)}.md`)
        : [],
    read: async (path) => toMarkdown(invented(Number(path.slice("items/2031-01-01/".length, -3)))),
  };
  const record = await ServedRecord.open(files, new Checker(), readonly, () => () => {});
  assert.equal((await record.summaries("")).length, count);
  return record;
}

async function heap() {
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(global.gc, "Run with --expose-gc");
  global.gc();
  return process.memoryUsage().heapUsed;
}

await load(1000);
const before = await heap();
const record = await load(12000);
const bytes = (await heap()) - before;
const items = await record.items();
const average = bytes / items.length;
console.log(`${items.length} items, ${bytes} bytes retained, ${average.toFixed(1)} bytes/item`);
assert.ok(average > 0 && average <= 1500);

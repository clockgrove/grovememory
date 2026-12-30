import { mock } from "node:test";
import { correct } from "../../src/corrections.ts";
import { writeDecisions } from "../../src/decide.ts";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { day } from "./items.ts";
import { scripted, search } from "./models.ts";
import { testRedactor } from "./redactor.ts";

export const operations = {
  async save(record: MemoryRecord) {
    const { models } = scripted({
      writes: {
        green: [{ sentence: "Paint the door green." }, { sentence: "Paint the gate green." }],
      },
    });
    await writeDecisions(record, search, models);
  },
  async correct(record: MemoryRecord) {
    await correct(record, {
      id: "tap",
      of: "m1-first-d1",
      says: "only once",
      from: "page",
      sampled: false,
    });
  },
  async erase(record: MemoryRecord) {
    if ((await record.erased()).includes("m1")) await record.finishErasing();
    else await record.erase("m1");
  },
};

if (import.meta.main) {
  mock.timers.enable({ apis: ["Date"], now: Date.parse(day(3)) });
  const [, , folder, operation] = process.argv;
  if (!folder || !operation || !Object.hasOwn(operations, operation))
    throw new Error("Expected folder and operation");
  const record = new MemoryRecord(new LocalFolder(folder), testRedactor());
  await operations[operation as keyof typeof operations](record);
}

import { test } from "node:test";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { operations } from "./helpers/recover.ts";
import { checkRecovery } from "./helpers/recovery-sweep.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("reopening the record in process recovers every interrupted write", async (t) => {
  await checkRecovery(t, async (folder, operation) => {
    await operations[operation](new MemoryRecord(new LocalFolder(folder), testRedactor()));
  });
});

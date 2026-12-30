import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { checkRecovery } from "../helpers/recovery-sweep.ts";

test("a new process recovers the same record after every interrupted write", async (t) => {
  await checkRecovery(t, async (folder, operation) => {
    await promisify(execFile)(process.execPath, ["test/helpers/recover.ts", folder, operation]);
  });
});

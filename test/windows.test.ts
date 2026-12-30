import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../src/grovememory.ts";

test("Windows rejects service commands before loading Unix code", async (t) => {
  const originalExitCode = process.exitCode;
  t.after(() => {
    process.exitCode = originalExitCode;
  });
  const stdout = t.mock.method(console, "log", () => {});
  const stderr = t.mock.method(console, "error", () => {});
  for (const args of [
    ["setup"],
    ["setup", "--check"],
    ["service"],
    ["service", "status"],
    ["uninstall"],
  ]) {
    process.exitCode = 0;
    stderr.mock.resetCalls();
    await main(args, "win32");
    assert.equal(process.exitCode, 1, args.join(" "));
    assert.equal(stdout.mock.callCount(), 0, args.join(" "));
    assert.deepEqual(
      stderr.mock.calls.map((call) => call.arguments),
      [["Windows is not supported yet."]],
      args.join(" "),
    );
  }
});

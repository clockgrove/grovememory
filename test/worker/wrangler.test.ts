import assert from "node:assert/strict";
import { test } from "node:test";
import { runWrangler } from "../../scripts/cloudflare.ts";

test("Wrangler errors stay readable without a token and redact a supplied token", async () => {
  const invalid = "unknown-wrangler-command";
  for (const token of [undefined, "", invalid]) {
    const run = runWrangler({
      PATH: process.env.PATH,
      CLOUDFLARE_CF_FETCH_ENABLED: "false",
      CLOUDFLARE_API_TOKEN: token,
    });
    await assert.rejects(run([invalid]), (error: Error) => {
      assert.equal(error.message.includes(invalid), !token);
      assert.equal(error.message.includes("<token>"), !!token);
      return true;
    });
  }
});

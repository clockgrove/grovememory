import assert from "node:assert/strict";
import test from "node:test";
import { createSender } from "../src/sending.ts";
import { LocalFolder } from "../src/storage.ts";
import { Usage } from "../src/usage.ts";
import { feedRun } from "./helpers/feed.ts";

test("the sender remembers a comparison across send-only and incremental rounds", async (t) => {
  const requests: string[] = [];
  const { run } = await feedRun(t, {
    server: {
      open: async () => {
        throw new Error("unexpected connection");
      },
      ask: async () => async (path) => {
        if (path.split("?")[0] === "/v1/files")
          requests.push(path.split("?")[1] ? "incremental" : "full");
        return Response.json(path.startsWith("/v1/items") ? [] : {});
      },
    },
  });
  run.options.usage = new Usage(new LocalFolder(run.options.settings + "/usage"), "feeder");
  const extracts: number[] = [];
  const sender = createSender(
    run,
    () => {},
    () => extracts.push(requests.length),
  );
  t.after(sender.stop);
  for (const start of [sender.ask, sender.ask, sender.requestRound, sender.compareAll]) {
    start();
    await sender.over();
  }
  assert.deepEqual(requests, ["full", "incremental", "full"]);
  assert.deepEqual(extracts, [1, 3]);
});

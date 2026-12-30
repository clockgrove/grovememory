import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { kindOf, SetupError } from "../src/failure.ts";
import { openModels } from "../src/models.ts";
import { Event } from "../src/usage.ts";

test("provider refusal records key and credit separately without the reply", async () => {
  for (const [first, second, why] of [
    [401, 401, "SetupError, status 401"],
    [402, 402, "SetupError, status 402"],
    [401, 402, "KeyAndCreditRefused"],
  ] as const) {
    const models = await openModels(
      { AI_GATEWAY_API_KEY: "one", OPENROUTER_API_KEY: "two" },
      (async (url: unknown) =>
        Response.json(
          { error: { message: "private reply", type: "x" } },
          { status: String(url).includes("openrouter.ai") ? second : first },
        )) as typeof fetch,
    );
    for (const ask of [
      () =>
        models.answer("a/b", {
          instructions: "Pick",
          prompt: "paint",
          schema: z.object({ color: z.string() }),
        }),
      () =>
        models.choose("a/b", {
          text: "paint",
          question: "Which?",
          choices: { red: "Red", blue: "Blue" },
        }),
    ])
      await assert.rejects(ask(), (error) => {
        assert.ok(error instanceof SetupError);
        const event = Event.parse({
          v: 1,
          kind: "failure",
          source: "feeder",
          where: "dream",
          at: new Date().toISOString(),
          why: kindOf(error),
        });
        assert.ok(event.kind === "failure");
        assert.equal(event.why, why);
        assert.ok(!JSON.stringify(event).includes("private reply"));
        return true;
      });
  }
});

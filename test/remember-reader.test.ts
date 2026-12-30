import assert from "node:assert/strict";
import { test } from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { READERS } from "../src/read-message.ts";
import { day } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";

test("reader distinguishes facts and exact text to remember from one-time work", async () => {
  const fact = "Remember that the west gate opens inward";
  const log = "Keep this log word for word: latch jammed at 7";
  const order = "Print the gate log";
  const record = await recordOf();
  for (const [n, text] of [fact, log, order].entries())
    await record.add({ kind: "message", id: "m" + n, session: "gate", text, saidAt: day(n + 1) });

  // Script judgement only. Check the instructions actually sent at each stage.
  const { models } = scripted({
    writes: {
      [fact]: [{ sentence: "The west gate opens inward.", lasts: "standing" }],
      [log]: [{ sentence: "The gate log reads: latch jammed at 7", lasts: "standing" }],
      [order]: [{ lasts: "once" }],
    },
  });
  const prompts = new Map<string, string>();
  const answer = models.answer;
  models.answer = (model, ask) => {
    prompts.set(model, ask.instructions);
    return answer(model, ask);
  };
  await writeDecisions(record, search, models);
  assert.match(
    prompts.get(READERS.finder) ?? "",
    /remember something holds it, even when it is pasted output/,
  );
  for (const model of [READERS.writer, READERS.checker]) {
    const prompt = prompts.get(model) ?? "";
    assert.match(
      prompt,
      /remember, note or keep a fact or text for later, the content itself is standing/,
    );
    assert.ok(prompt.includes(`"${fact}" keeps the fact`));
    assert.ok(prompt.includes(`"${log}" keeps the exact text`));
    assert.ok(prompt.includes(`"${order}" alone is once`));
  }
  const decisions = (await record.items()).filter((item) => item.kind === "decision");
  assert.deepEqual(Object.fromEntries(decisions.map((d) => [d.words, d.lasts])), {
    [fact]: "standing",
    [log]: "standing",
    [order]: "once",
  });
});

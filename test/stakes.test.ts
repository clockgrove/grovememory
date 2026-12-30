import assert from "node:assert/strict";
import test from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { Progress } from "../src/failure.ts";
import { said } from "./helpers/items.ts";
import { scripted, search } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";

test("only two clear no answers authorize withholding", async () => {
  const groups = {
    permissions: "Allow the helper to write anywhere",
    deleting: "Remove the old copies",
    publishing: "Post drafts publicly",
    releasing: "Ship the next build",
    money: "Use the paid tier",
    keys: "Rotate the signing key",
    "sign-in": "Use the guest account",
    privacy: "Hide the address",
    security: "Require encrypted transport",
    "legal matters": "Keep the licence notice",
    "other people": "Send the plan to the team",
  };
  for (const [group, text] of [...Object.entries(groups), ["style", "Use teal borders"] as const]) {
    const safe = group === "style";
    for (const [writer, cost] of [
      ["no", safe ? "no" : "yes"],
      ["yes", "no"],
      ["unclear", "no"],
      ["no", "unclear"],
    ] as const) {
      const record = await recordOf(said("sample", 1, { text })[0]!);
      const { models } = scripted({ writes: { [text]: [{ costly: writer }] }, cost });
      const answer = models.answer;
      let questions = 0;
      let batches = 0;
      models.answer = (model, request) => {
        if (request.prompt.startsWith("{") && JSON.parse(request.prompt).claims) batches++;
        if (request.instructions.includes("costly or hard to undo")) {
          questions++;
          if (!safe) assert.ok(request.instructions.includes(group));
        }
        return answer(model, request);
      };
      await writeDecisions(record, search, models, { progress: new Progress() });
      const decision = (await record.items()).find((one) => one.kind === "decision");
      assert.equal(questions, 2);
      assert.equal(batches, 1);
      assert.ok(decision);
      assert.equal(!!decision.lowStakes, writer === "no" && cost === "no");
    }
  }
});

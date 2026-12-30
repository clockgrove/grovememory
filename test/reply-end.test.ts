import assert from "node:assert/strict";
import { test } from "node:test";
import { dueBatches } from "../src/acted.ts";
import { handOver } from "../src/hook.ts";
import type { ItemOf, Message } from "../src/items.ts";
import type { EventOf } from "../src/usage.ts";
import { day } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("the hook and judge quote the same whole characters at the reply limit", async () => {
  const extract: ItemOf<"extract"> = {
    kind: "extract",
    id: "work",
    session: "bench",
    saidAt: day(2),
    until: day(2),
    receivedAt: day(2),
    decisions: [],
    messages: [],
    text: "Painted the door.",
  };
  const told: EventOf<"told"> = {
    kind: "told",
    source: "hook",
    v: 1,
    at: day(1),
    session: extract.session,
    on: "UserPromptSubmit",
    messages: ["request"],
    characters: 600,
    left: 0,
    decisions: [],
  };
  const tail = "x".repeat(498);
  for (const [answering, expected, prefix] of [
    [`🌳y${tail}`, `y${tail}`, "..."],
    [`🌳${tail}`, `🌳${tail}`, ""],
  ] as const) {
    const message: Message = {
      kind: "message",
      id: "request",
      session: "shed",
      saidAt: day(1),
      receivedAt: day(1),
      text: "Yes.",
      answering,
    };
    const { text } = await handOver([message], testRedactor());
    const [batch] = dueBatches([message, extract], [told], day(3));
    assert.ok(text.isWellFormed());
    assert.ok(text.endsWith(`They were answering this:\n> ${prefix}${expected}`));
    assert.deepEqual(batch?.asked[0]?.evidence, [expected]);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { cases, example } from "../evals/score-sessions.ts";
import { blindness } from "../src/blind.ts";

test("both judges can read 36 distinct invented cases without labels", () => {
  const blind = blindness([]);
  const inputs = cases.map((row) => blind.strip(example(row)));
  assert.equal(new Set(inputs.map((r) => JSON.stringify(r))).size, 36);
  assert.deepEqual(
    [...Map.groupBy(cases, ([answer]) => answer)].map(([answer, rows]) => [answer, rows.length]),
    [
      ["by", 6],
      ["against", 6],
      ["unrelated", 6],
      ["unclear", 6],
      ["did", 6],
      ["didnt", 6],
    ],
  );
  for (const reading of inputs) {
    assert.deepEqual(Object.keys(reading), ["work", "requests", "subjects"]);
    assert.ok(reading.work && reading.subjects[0]?.text);
  }
});

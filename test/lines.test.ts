import assert from "node:assert/strict";
import { test } from "node:test";
import { line, marked } from "../src/answer-text.ts";
import { testRedactor } from "./helpers/redactor.ts";

const ENDS = ["\n", "\r", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029"];

test("each character that can end a line starts a new marked line", () => {
  for (const end of ENDS) {
    assert.equal(marked(`oil${end}the latch${end}`), `> oil${end}> the latch${end}> `);
    assert.equal(line(`oil${end}the latch${end}`), "> oil the latch");
  }
});

test("a credential is found on the line after its label, however the line ends", async () => {
  const redactor = testRedactor();
  for (const end of ENDS)
    for (const mark of ["", "[pasted] "]) {
      const [text] = await redactor.redact([`${mark}Password:${end}${mark}oak-91x-forest`]);
      assert.match(text ?? "", /\[secret:[\da-f]{10}\]$/, JSON.stringify(end + mark));
      assert.ok(text?.startsWith(`${mark}Password:${end}${mark}`));
    }
});

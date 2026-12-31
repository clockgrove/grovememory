import assert from "node:assert/strict";
import { test } from "node:test";
import { findFormats } from "../src/formats.ts";

test("integer token counts keep their closing punctuation", () => {
  for (const text of [
    '{"max_output_tokens":12000}',
    "max_output_tokens:12000}",
    '"inputTokens": 48211,',
    "outputTokens=311)",
    "TOKENS=48211]})",
  ])
    assert.deepEqual(findFormats(text), [], text);
});

test("other assignments and non-count values still come out", () => {
  for (const text of [
    "token:12000}",
    "password=48211)",
    "tokens_backup=48211]",
    "tokens: 8f2kq0ab12",
    "tokens=12000}abc",
    'tokens="12000}"',
  ]) {
    const start = text.search(/\d/);
    assert.deepEqual(
      findFormats(text),
      [{ type: "secret", start, end: text.endsWith('"') ? text.length - 1 : text.length }],
      text,
    );
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { findFormats } from "../src/formats.ts";

test("slashes preserve detection of keys, assignments, link credentials and webhooks", () => {
  for (const [prefix, value] of [
    ["", "w8Qz3mT2/4xY7p9Jk6vB0cN2r5sL8dF1"],
    ["secret=", "oak/9fern/vale"],
    ["https://orchard.example/reset/", "a8z3k9w2"],
    ["https://hooks.slack.com/services/", "orchard123/branch456/leaf789"],
  ] as const) {
    const text = prefix + value;
    assert.deepEqual(
      findFormats(text),
      [{ type: "secret", start: prefix.length, end: text.length }],
      prefix,
    );
  }
});

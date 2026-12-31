import assert from "node:assert/strict";
import { test } from "node:test";
import { findFormats } from "../src/formats.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("lowercase paths retain identifiers and hide both home names", async () => {
  const home =
    "/home/fern/.studio-one/projects/-home-fern/34e4c97e-0b1d-4c3a-96c6-33eb951bd123.jsonl";
  const paths = [
    "~/.cache/studio/releases/9f2c4e7ab1d05c3386fa47e21b9c0d5e7f8a1b2c-myaz0fm/plugin",
    "node_modules/.pnpm/kiln-core@1.2.3_9f2c4e7a/node_modules/kiln-core",
    "/build/2026-12-31/12/34/56/78/90/123456789/index",
  ];
  const [first, ...rest] = await testRedactor().redact([home, ...paths], { readNames: false });
  assert.equal(
    first?.replaceAll(/\[user:[\da-f]{10}\]/g, "[user]"),
    home.replaceAll("fern", "[user]"),
  );
  assert.deepEqual(rest, paths);
});

test("lowercase paths retain SHA digests with algorithm names", () => {
  const hex = "9f2c4e7ab1d05c33";
  assert.deepEqual(findFormats("~/.ollama/models/blobs/sha256-" + hex.repeat(4)), []);
  assert.deepEqual(findFormats("store/v3/files/sha512-" + hex.repeat(8)), []);
});

test("only lowercase slash runs isolate a random component", () => {
  const part = "q9x7w2r8".repeat(5);
  const path = "dir/sub/" + part + "/tail";
  assert.deepEqual(findFormats(path), [{ type: "secret", start: 8, end: 8 + part.length }]);
  for (const text of [path.replace("dir", "Dir"), path.replaceAll("/", "-")])
    assert.deepEqual(findFormats(text), [{ type: "secret", start: 0, end: text.length }]);
});

test("lowercase paths isolate prefixed and grouped random components", () => {
  for (const part of [
    "session_k3j4h5g6f7d8s9a0q1w2e3r4t5y6u7i8o9p0",
    "ab12-cd34-ef56-gh78-ij90-kl12-mn34-op56",
  ]) {
    assert.deepEqual(findFormats("dir/sub/" + part + "/tail"), [
      { type: "secret", start: 8, end: 8 + part.length },
    ]);
  }
});

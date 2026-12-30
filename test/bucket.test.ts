import assert from "node:assert/strict";
import { test } from "node:test";
import type { R2Bucket, R2ListOptions } from "@cloudflare/workers-types";
import { etagsIn } from "../src/bucket.ts";

test("bucket listing follows three-key pages with and without a start key", async () => {
  const prefix = "events/";
  const keys = Array.from("abcdefghij", (letter) => prefix + letter);
  for (const start of [0, 2]) {
    const after = keys[start - 1];
    let offset = start;
    const bucket = {
      async list(options: R2ListOptions) {
        assert.equal(options.prefix, prefix);
        assert.equal(options.startAfter, offset === start ? after : undefined);
        assert.equal(options.cursor, offset === start ? undefined : `page-${offset}`);
        assert.ok(offset < keys.length);
        const objects = keys.slice(offset, offset + 3).map((key) => ({ key, etag: `tag-${key}` }));
        offset += objects.length;
        return { objects, truncated: offset < keys.length, cursor: `page-${offset}` };
      },
    };
    const found = await etagsIn(bucket as unknown as R2Bucket, prefix, after);
    assert.deepEqual(
      [...found],
      keys.slice(start).map((key) => [key, `tag-${key}`]),
    );
  }
});

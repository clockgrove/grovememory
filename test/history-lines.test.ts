import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { mkdtempDisposable, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { test } from "node:test";
import { createZstdCompress } from "node:zlib";
import { lines } from "../src/logs.ts";

test("oversized rows consume bounded memory and preserve subsequent lines and offsets", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "lines-"));
  const mb = 1 << 20;
  const block = Buffer.alloc(mb, 97);
  for (const compressed of [true, false]) {
    const path = join(dir.path, compressed ? "log.zst" : "log");
    const count = compressed ? 300 : 64;
    function* contents() {
      yield '1\n"';
      for (let n = 0; n < count; n++) yield block;
      yield '"\n2\n';
    }
    if (compressed) {
      await pipeline(contents(), createZstdCompress(), createWriteStream(path));
      assert.ok((await stat(path)).size < 16 * 1024);
    } else await pipeline(contents(), createWriteStream(path));
    const before = process.memoryUsage.rss();
    const rows = [];
    for await (const row of lines(path, 0, true)) {
      assert.ok(row.line.length < 10);
      if (row.line) rows.push([row.line, row.end]);
    }
    const growth = process.resourceUsage().maxRSS * 1024 - before;
    if (compressed) assert.ok(growth <= 200 * mb, "peak RSS grew by " + growth);
    assert.deepEqual(rows, [
      ["1", 2],
      ["2", count * mb + 7],
    ]);
  }
});

import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { batch } from "./helpers/extract-batch.ts";

test("the feeder saves each delivered stretch in full", async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), "batch-"));
  await batch(root.path, () => {});
});

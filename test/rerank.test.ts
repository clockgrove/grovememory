import assert from "node:assert/strict";
import { test } from "node:test";
import { trial } from "../src/rerank-model.ts";
import { home } from "./helpers/setup.ts";
import { fakeCard } from "./helpers/rerank.ts";

test("time warm full windows and take the largest pool within one second", async () => {
  for (const [perText, pool] of [
    [5, 100],
    [10, 60],
    [20, 30],
    [25, undefined],
  ] as const) {
    let clock = 0;
    const calls: number[] = [];
    const result = await trial(
      async (_, texts) => {
        assert.ok(texts.every((t) => t.length === 1200));
        calls.push(texts.length);
        clock += calls.length === 1 ? 4000 : perText * texts.length;
        return texts.map(() => 1);
      },
      () => clock,
    );
    assert.equal(result, pool);
    assert.deepEqual(calls, [10, 138, 75, 45].slice(0, pool === 100 ? 2 : pool === 60 ? 3 : 4));
  }
});

test("rerank on checks the card and needs consent before the Linux install", async (t) => {
  const h = await home(t);
  assert.match(h.cli(["rerank", "on", "--yes"], 1), /NVIDIA card and a working NVIDIA driver/);
  h.env.NODE_OPTIONS = fakeCard("cuda");
  assert.match(h.cli(["rerank", "on"], 1), /Use --yes/);
  const out = h.cli(["rerank", "on", "--yes"]);
  assert.match(out, /300 MB.*717 MB.*install CUDA.*install model.*on \(cuda, 100 candidates\)/s);
  assert.match(h.cli(["status"]), /on \(cuda, 100 candidates\)/);
});

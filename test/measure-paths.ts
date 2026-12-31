// Run with node test/measure-paths.ts. Compare medians on the same machine.
import { findFormats } from "../src/formats.ts";

const line =
  [
    "~/.cache/studio/releases/9f2c4e7ab1d05c3386fa47e21b9c0d5e7f8a1b2c-myaz0fm/plugin",
    "node_modules/.pnpm/kiln-core@1.2.3_9f2c4e7a/node_modules/kiln-core",
    "/studio/projects/2026-07-12/34e4c97e-0b1d-4c3a-96c6-33eb951bd123.jsonl",
  ].join(" ") + "\n";
for (const mib of [1, 2, 4]) {
  const text = line.repeat(Math.ceil((mib * 1024 ** 2) / line.length));
  const times = [];
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    findFormats(text);
    times.push(Math.round(performance.now() - start));
  }
  times.sort((a, b) => a - b);
  console.log(mib, "MiB", times, "ms, median", times[2]);
}

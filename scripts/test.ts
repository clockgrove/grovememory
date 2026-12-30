import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join } from "node:path";

/** Other work on a shared machine. A CI runner is ours alone: its load is what the last step left. */
export const loadOf = (env: NodeJS.ProcessEnv, load = loadavg()[0]) => (env.CI ? 0 : load);

export function testArgs(args: string[], cpus = availableParallelism(), load = 0) {
  const options = [...args];
  // Many simultaneous file workers can starve the live feeder's timed checkpoints.
  // Reserve one CPU for child processes such as the detached search redactor.
  const limit = Math.max(1, Math.min(8, cpus - 1 - Math.ceil(load)));
  if (cpus - 1 > limit && !args.some((arg) => /^--test-concurrency(=|$)/.test(arg)))
    options.unshift(`--test-concurrency=${limit}`);
  if (!args.some((arg) => !arg.startsWith("-") && arg.endsWith(".test.ts")))
    options.push("test/*.test.ts");
  return options;
}

if (import.meta.main) {
  if (Number(process.versions.node.split(".")[0]) < 26)
    throw new Error(`The tests need Node 26 or later. This is ${process.version}.`);
  // Hooks and their detached helpers load the same modules under a short deadline.
  using cache = mkdtempDisposableSync(join(tmpdir(), "unit-compile-"));
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_COMPILE_CACHE: cache.path };
  delete env.NODE_DISABLE_COMPILE_CACHE;
  const result = spawnSync(
    process.execPath,
    [
      // A test whose cleanup never ends fails, and does not hold the run.
      ...["--test", "--test-timeout=300000", "--test-force-exit"],
      ...testArgs(process.argv.slice(2), availableParallelism(), loadOf(process.env)),
    ],
    {
      stdio: "inherit",
      env,
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

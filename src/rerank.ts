import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { packed, prepare, problem, release } from "./parts.ts";
import { card } from "./rerank-card.ts";
import { choice, configure, modelsDir } from "./rerank-config.ts";

const modulePath = packed
  ? join(release("decisions"), "dist/src/rerank-model.js")
  : join(import.meta.dirname, "rerank-model.ts");

export async function loadModel() {
  const enabled = choice();
  if (!enabled?.pool) throw new Error("Better ordering is off.");
  const api: typeof import("./rerank-model.ts") = await import(pathToFileURL(modulePath).href);
  return api.loadModel(enabled.provider);
}

type Ask = (prompt: string) => Promise<string>;

export async function offer(ask?: Ask, setup = false) {
  const previous = choice();
  if (setup && previous?.pool === null) return;
  const provider = card();
  if (!provider) {
    if (!setup)
      throw new Error(
        "No usable graphics card. Linux needs an NVIDIA card and a working NVIDIA driver. A Mac needs Apple silicon.",
      );
    return;
  }
  const packages = packed && !!(await problem("decisions"));
  if (!setup || !previous?.pool) {
    const size =
      provider === "cuda"
        ? "300 MB for the model and 717 MB for NVIDIA files"
        : "600 MB for the model";
    console.log(
      "Better local ordering for past_find downloads " +
        size +
        (packages ? ", plus GroveIndex and dependencies (about 1 GB on disk)" : "") +
        ".",
    );
    if (
      ask &&
      !["", "y", "yes"].includes((await ask("Enable better ordering? [Y/n]")).trim().toLowerCase())
    )
      return;
  }
  if (packages) await prepare("decisions");
  // Setup may already have loaded the CPU runtime for decisions. CUDA must load first.
  const result = spawnSync(process.execPath, [modulePath, provider], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Could not prepare better ordering. Try grovememory rerank on again.");
}

export async function rerank(args: string[]) {
  const [action, flag, ...extra] = args;
  if (!extra.length && action === "off" && (!flag || flag === "--remove")) {
    await configure({ pool: null });
    if (flag) await rm(modelsDir, { recursive: true, force: true });
    console.log("Better ordering is off.");
    return;
  }
  if (extra.length || action !== "on" || (flag && flag !== "--yes"))
    throw new Error("Use grovememory rerank on [--yes] or off [--remove].");
  await offer(
    flag
      ? undefined
      : async (prompt) => {
          if (!process.stdin.isTTY) throw new Error("Use --yes to confirm without a terminal.");
          const input = createInterface({ input: process.stdin, output: process.stdout });
          try {
            return await input.question(prompt + " ");
          } finally {
            input.close();
          }
        },
  );
}

if (import.meta.main) {
  try {
    await rerank(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

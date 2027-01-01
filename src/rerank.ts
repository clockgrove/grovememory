import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { packed, parts, prepare, problem, release } from "./parts.ts";
import { restartRunningFeeder } from "./service.ts";
import { card } from "./rerank-card.ts";
import { choice, configure, modelsDir } from "./rerank-config.ts";

const marker = ".rerank-only";
export async function sharePackages() {
  await rm(join(release("decisions"), marker), { force: true });
}

async function removeFiles() {
  await rm(modelsDir, { recursive: true, force: true });
  const folder = join(parts, "decisions");
  if (!existsSync(folder)) return;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = join(folder, entry.name);
    if (existsSync(join(path, marker))) await rm(path, { recursive: true, force: true });
  }
}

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
  if (
    !setup ||
    !previous?.pool ||
    previous.provider !== provider ||
    packages ||
    !previous.files?.length ||
    !previous.files.every((file) => existsSync(join(modelsDir, file)))
  ) {
    const size =
      provider === "cuda"
        ? "300 MB for the model and 717 MB for NVIDIA files"
        : "600 MB for the model";
    console.log(
      "Better local ordering for past_find downloads " +
        size +
        (packages
          ? ", plus GroveIndex and dependencies (about 350 MB to download, 1 GB on disk)"
          : "") +
        ".",
    );
    if (
      ask &&
      !["", "y", "yes"].includes((await ask("Enable better ordering? [Y/n]")).trim().toLowerCase())
    ) {
      if (setup && previous?.pool) await configure({ pool: null });
      return;
    }
  }
  if (packages) {
    const target = release("decisions");
    const fresh = !existsSync(target);
    await prepare("decisions");
    if (fresh) await writeFile(join(target, marker), "", { mode: 0o600 });
  }
  // Setup may already have loaded the CPU runtime for decisions. CUDA must load first.
  const result = spawnSync(process.execPath, [modulePath, provider], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Could not prepare better ordering. Try grovememory rerank on again.");
  if (choice()?.pool) await restartRunningFeeder();
}

export async function rerank(args: string[]) {
  const [action, flag, ...extra] = args;
  if (!extra.length && action === "off" && (!flag || flag === "--remove")) {
    await configure({ pool: null });
    if (flag) await removeFiles();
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

import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeWhole } from "./whole-file.ts";

const home = join(homedir(), ".grovememory");
export const socketPath = join(home, "run", "rerank.sock");
export const modelsDir = join(home, "rerank");
const option = join(home, "rerank.json");
const timing = join(modelsDir, "last-ms");
export type Pool = 100 | 60 | 30;
type Choice = { pool: Pool; provider: "coreml" | "cuda"; files?: string[] } | { pool: null };

export function choice(): Choice | undefined {
  try {
    const { pool, provider, files } = JSON.parse(readFileSync(option, "utf8"));
    if (pool === null) return { pool };
    if (
      (pool === 100 || pool === 60 || pool === 30) &&
      (provider === "coreml" || provider === "cuda")
    )
      return {
        pool,
        provider,
        files:
          Array.isArray(files) && files.every((f) => typeof f === "string") ? files : undefined,
      };
  } catch {
    // A missing or unreadable option leaves ordinary search available.
  }
}

export function rerankPool() {
  return choice()?.pool ?? undefined;
}

export async function configure(value: Choice) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeWhole(option, JSON.stringify(value) + "\n");
}

export async function recordTiming(ms: number) {
  await writeWhole(timing, String(Math.round(ms)));
}

export function status() {
  const enabled = choice();
  let last = "no search yet";
  try {
    const ms = Number(readFileSync(timing, "utf8"));
    if (Number.isFinite(ms)) last = ms + " ms";
  } catch {
    // No successful score yet.
  }
  return (
    "Better ordering: " +
    (enabled?.pool ? "on (" + enabled.provider + ", " + enabled.pool + " candidates)" : "off") +
    ". Last search scoring time: " +
    last +
    "."
  );
}

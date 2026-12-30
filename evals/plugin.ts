import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function caseFiles() {
  return readdirSync("evals", { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith("/case.yaml"))
    .sort();
}

// The checkout also contains live SessionStart and prompt hooks.
export function stagePlugin(root: string) {
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin/plugin.json"), JSON.stringify({ name: "grovememory" }));
  for (const skill of readdirSync("skills").sort()) {
    const folder = join("skills", skill);
    mkdirSync(join(root, folder), { recursive: true });
    for (const file of ["SKILL.md", "reference.md"]) {
      copyFileSync(join(folder, file), join(root, folder, file));
    }
  }
  for (const path of caseFiles()) {
    const file = join("evals", path);
    mkdirSync(join(root, dirname(file)), { recursive: true });
    copyFileSync(file, join(root, file));
  }
}

if (import.meta.main) {
  const root = mkdtempSync(join(tmpdir(), "skill-evals-"));
  try {
    stagePlugin(root);
    const args = [
      "plugin",
      "eval",
      ".",
      "--trust-plugin",
      "--no-publish",
      "--runs",
      "3",
      "--threshold",
      "1",
    ];
    // Paired scoring excludes required Skill calls, so score routing independently.
    for (const mode of [
      ["--ablation", "none"],
      ["--case", "task-*"],
    ]) {
      const result = spawnSync("claude", [...args, ...mode], { cwd: root, stdio: "inherit" });
      if (result.error) throw result.error;
      if (result.signal) {
        process.exitCode = 1;
        break;
      }
      if (result.status !== 0) process.exitCode = result.status ?? 1;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

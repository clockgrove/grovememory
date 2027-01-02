import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["src/grovememory.ts", ...args], { encoding: "utf8" });
}

test("help distinguishes Cloudflare deployment from local setup", () => {
  const help = cli("--help");
  assert.equal(help.status, 0);
  const usage =
    "deploy --check | --owner <email> [--dry-run] [--subdomain <name>] [--new-keys]   Put the server on Cloudflare with CLOUDFLARE_API_TOKEN";
  assert.ok(help.stdout.split("\n").includes("  " + usage));
  assert.match(
    help.stdout,
    /^ {2}setup \[--check \| --search-only \[--turn-off-decisions\]\] \[--no-rerank\] {3}Install or check the local memory$/m,
  );
  assert.equal(cli("deploy", "--help").stdout, "Usage: grovememory " + usage + "\n");
});

test("set-up is an unknown command", () => {
  for (const name of ["set-up", "missing-command"]) {
    const result = cli(name, "--help");
    assert.equal(result.status, 1);
    assert.equal(
      result.stderr,
      "Unknown command. Use deploy for Cloudflare or setup for local memory. Run grovememory --help.\n",
    );
  }
});

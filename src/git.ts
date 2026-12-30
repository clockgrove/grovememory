import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Missing repository, remote or Git executable leaves the caller without a name. */
export async function git(folder: string, ...args: string[]) {
  try {
    return (await run("git", ["-C", folder, ...args])).stdout;
  } catch {
    return "";
  }
}

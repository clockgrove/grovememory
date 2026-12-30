import { access, constants } from "node:fs/promises";
import { dirname, join } from "node:path";

export function outside(target: string) {
  return `Cannot reach ${target.replace(/[\r\n]/g, " ")}. Run the same command outside the sandbox.`;
}

export function writeFailure(error: unknown, fallback: string): string | undefined {
  if (!(error instanceof Error)) return;
  const { code, path, syscall } = error as NodeJS.ErrnoException;
  if (
    code === "EROFS" ||
    code === "EACCES" ||
    code === "EPERM" ||
    code === "ERR_ACCESS_DENIED" ||
    (code === "ENOENT" && ["mkdir", "open", "rename", "link", "unlink"].includes(syscall ?? ""))
  ) {
    return outside(path ? (syscall === "mkdir" ? path : dirname(path)) : fallback);
  }
  return writeFailure(error.cause, fallback);
}

// Check before opening models. A new index or record inherits access from its parent.
export async function writable(folder: string) {
  if (process.permission && !process.permission.has("fs.write", join(folder, ".tmp"))) return false;
  for (let path = folder; ; path = dirname(path)) {
    try {
      await access(path, constants.W_OK);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path)
        return false;
    }
  }
}

import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
export async function bytes(folder: string) {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) total += await bytes(path);
    else if (entry.isFile()) total += (await lstat(path)).size;
  }
  return total;
}

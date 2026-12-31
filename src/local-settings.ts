import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export async function setting(folder: string, name: string) {
  try {
    return (await readFile(join(folder, name), "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}

export const recordPathError = "Set the local record-dir to an absolute path.";

export async function localRecord(folder: string, home?: string) {
  const override = process.env.GROVEMEMORY_DIR;
  const saved = override === undefined ? await setting(folder, "record-dir") : "";
  const path = override ?? (saved || (home && join(home, "record")));
  return { record: path && isAbsolute(path) ? path : undefined, fromSettings: !!saved };
}

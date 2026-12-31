import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const decisionsOff =
  "Decisions are off. Run grovememory setup and choose search with decisions to turn them on.";

export async function feederSettings(settings: string) {
  try {
    return JSON.parse(await readFile(join(settings, "feeder.json"), "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
      return undefined;
    throw error;
  }
}

export function searchOnlyMode(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "searchOnly" in value &&
    value.searchOnly === true
  );
}

export async function isSearchOnly(settings: string) {
  return searchOnlyMode(await feederSettings(settings));
}

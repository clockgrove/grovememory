import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SetupError } from "./failure.ts";

/** Literal openings supplied by the owner. Never include their text in an error or report. */
export async function notMine(settings = process.env.GROVEMEMORY_CONFIG_DIR) {
  const openings: string[] = [];
  if (settings) {
    let text = "";
    try {
      text = await readFile(join(settings, "not-mine"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const opening = line.trim();
      if (!opening || opening.startsWith("#")) continue;
      if ([...opening].length < 20)
        throw new SetupError(`not-mine line ${index + 1} needs at least 20 characters.`);
      openings.push(opening);
    }
  }
  return (text: string) => {
    const start = text.trimStart();
    return openings.some((opening) => start.startsWith(opening));
  };
}

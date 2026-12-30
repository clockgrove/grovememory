/**
 * Writes `keep-found.txt`, names that are never people: `node src/words.ts <folder>...` takes each
 * repository found in the folders, by its folder, its address and the packages it names as its own.
 *
 * Packages it only depends on are left out, since many have a person's first name.
 */
import { git } from "./git.ts";
import { writeWhole } from "./whole-file.ts";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { projectName } from "./items.ts";

const lines = (text: string) => text.split("\n").filter(Boolean);

/** The models a coding agent talks about, whose names people have too. */
const MODELS = ["Claude", "Claude Code", "Codex", "Gemini", "Opus", "Sonnet", "Haiku", "Fable"];

/** The names of every repository in a folder, which can be one itself. */
async function namesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  if (!entries.some(({ name }) => name === ".git")) {
    const inside = entries.filter((entry) => entry.isDirectory() && entry.name !== "node_modules");
    const gone = (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "EACCES") return []; // deleted since, or closed
      throw error;
    };
    const found = inside.map(({ name }) => namesIn(join(folder, name)).catch(gone));
    return (await Promise.all(found)).flat();
  }
  const addresses = lines(await git(folder, "config", "--get-regexp", "^remote\\..*\\.url$"));
  const manifests = lines(await git(folder, "ls-files", "package.json", "*/package.json"));
  const packages = await Promise.all(
    manifests.map(async (path) => {
      try {
        const { name } = JSON.parse(await readFile(join(folder, path), "utf8"));
        return typeof name === "string" ? [name, basename(name)] : [];
      } catch {
        return []; // a fixture that is broken on purpose, or a file deleted since
      }
    }),
  );
  return [basename(folder), ...addresses.map(projectName), ...packages.flat()];
}

export async function writeFoundWords(folders: string[], settings?: string): Promise<number> {
  if (!settings || !isAbsolute(settings))
    throw new Error("Set GROVEMEMORY_CONFIG_DIR to the full path of the settings' folder.");
  const names = [...MODELS, ...(await Promise.all(folders.map(namesIn))).flat()];
  const words = [...new Set(names.filter((name) => name))].sort();
  await mkdir(settings, { recursive: true, mode: 0o700 });
  await writeWhole(join(settings, "keep-found.txt"), `${words.join("\n")}\n`);
  return words.length;
}

if (import.meta.main) {
  const count = await writeFoundWords(process.argv.slice(2), process.env.GROVEMEMORY_CONFIG_DIR);
  console.log(`${count} names that are never removed.`);
}

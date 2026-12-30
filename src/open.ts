/** Opens the record and its redactor from folders on this machine, as the environment names them. */
import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { type Models, openModels, readSecret } from "./models.ts";
import { nameFinder } from "./names.ts";
import { Ready } from "./ready.ts";
import { MemoryRecord, type Refused } from "./record.ts";
import { projectNames, Redactor } from "./redact.ts";
import { draftOf } from "./whole-file.ts";
import { LocalFolder } from "./storage.ts";

export function folderIn(env: NodeJS.ProcessEnv, name?: string): string {
  const folder = env[name ?? "GROVEMEMORY_DIR"];
  if (!folder || !isAbsolute(folder))
    throw new Error(
      name
        ? `Set ${name} to the folder's full path.`
        : "Set GROVEMEMORY_DIR to the full path of the memory's folder.",
    );
  return folder;
}

/** The record in the folder GROVEMEMORY_DIR names. */
export function openRecord(
  env: NodeJS.ProcessEnv = process.env,
  redactor: Redactor = openRedactor(env),
  refused?: Refused,
): MemoryRecord {
  const folder = folderIn(env);
  const { changing } = new Ready(folder);
  return new MemoryRecord(new LocalFolder(folder), redactor, undefined, refused, changing);
}

/** The key in the folder, made at the first use. */
async function keyIn(folder: string): Promise<Buffer> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const saved = await readSecret(folder, "key");
  if (saved !== undefined) return parseKey(saved);
  const draft = await draftOf(join(folder, "key"), randomBytes(32).toString("hex"));
  await draft.create();
  return parseKey(await readSecret(folder, "key"));
}

function parseKey(text: string | undefined) {
  const key = Buffer.from(text ?? "", "hex");
  if (key.length !== 32) throw new Error("The redaction key is damaged. Restore it from a backup.");
  return key;
}

/** The lines of a word list. A line that starts with # is a comment. */
async function wordsIn(folder: string, name: string): Promise<string[]> {
  try {
    const lines = (await readFile(join(folder, name), "utf8")).split(/\r?\n/);
    return lines.map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function botLogin(login: string) {
  return login.toLowerCase().replace(/\[bot\]$/, "");
}

export async function githubBots(folder?: string): Promise<Set<string>> {
  const names = folder ? await wordsIn(folder, "github-bots.txt") : [];
  return new Set(names.map(botLogin));
}

function settingsIn(env: NodeJS.ProcessEnv) {
  const { GROVEMEMORY_CONFIG_DIR: folder, GROVEMEMORY_DIR: record } = env;
  if (!folder || !isAbsolute(folder))
    throw new Error("Set GROVEMEMORY_CONFIG_DIR to the full path of the settings' folder.");
  if (record && !/^\.\.(?:[/\\]|$)/.test(relative(record, folder)))
    throw new Error("GROVEMEMORY_CONFIG_DIR must be outside GROVEMEMORY_DIR.");
  return folder;
}

/** Match local project filters to the record without opening any model. */
export async function openProjects(env: NodeJS.ProcessEnv, createKey = false) {
  const folder = env.GROVEMEMORY_CONFIG_DIR;
  const remove = folder ? await wordsIn(folder, "remove.txt") : [];
  if (!folder || !remove.length) return (name: string) => name;
  const settings = settingsIn(env);
  if (createKey) return projectNames(await keyIn(settings), remove);
  const saved = await readSecret(settings, "key");
  return saved === undefined ? (name: string) => name : projectNames(parseKey(saved), remove);
}

/** The owner's `keep.txt`, and `keep-found.txt`, which `src/words.ts` writes. */
export const keptWords = async (folder: string) =>
  (await Promise.all(["keep.txt", "keep-found.txt"].map((name) => wordsIn(folder, name)))).flat();

/**
 * The redactor with the settings in the folder GROVEMEMORY_CONFIG_DIR names: `key`, the owner's
 * `keep.txt` and `remove.txt`, and `keep-found.txt`, which `src/words.ts` writes. `models` reads for
 * names, when the caller has it open already.
 */
export function openRedactor(env: NodeJS.ProcessEnv = process.env, models?: Models): Redactor {
  return new Redactor(async () => {
    const folder = settingsIn(env);
    // Readings made solely from the record need no name checks or provider key.
    let names: Promise<ReturnType<typeof nameFinder>> | undefined;
    const finder = () =>
      (names ??= (models ? Promise.resolve(models) : openModels(env)).then(
        (service) => nameFinder(service, env),
        (error) => {
          names = undefined;
          throw error;
        },
      ));
    const [keep, remove] = [await keptWords(folder), await wordsIn(folder, "remove.txt")];
    return {
      key: await keyIn(folder),
      ...{ keep, remove },
      names: {
        find: async (text) => (await finder()).find(text),
        filter: async (text, candidates) => (await finder()).filter(text, candidates),
      },
    };
  });
}

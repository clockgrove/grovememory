/** The page's files, read from this repository. A Worker has no disk and is given them as modules. */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PAGE_FILES, type PageFile, type PageFiles } from "./page.ts";

const PACKAGES: Partial<Record<PageFile, string>> = {
  "marked.js": "marked",
  "familjen.woff2":
    "@fontsource-variable/familjen-grotesk/files/familjen-grotesk-latin-wght-normal.woff2",
  "italic.woff2":
    "@fontsource-variable/familjen-grotesk/files/familjen-grotesk-latin-wght-italic.woff2",
  "geist-mono.woff2": "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
};

export async function readPageFile(name: PageFile) {
  const from = PACKAGES[name];
  const url = from ? import.meta.resolve(from) : new URL(`page/${name}`, import.meta.url).href;
  return new Uint8Array(await readFile(fileURLToPath(url)));
}

export async function readPageFiles(): Promise<PageFiles> {
  const read = async (name: PageFile) => [name, await readPageFile(name)] as const;
  const files = await Promise.all((Object.keys(PAGE_FILES) as PageFile[]).map(read));
  return Object.fromEntries(files) as PageFiles;
}

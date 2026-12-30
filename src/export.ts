/**
 * Writes every decision as an AI Decision Record:
 * `GROVEMEMORY_DIR=<folder> node src/export.ts <new or empty folder>`.
 * GROVEMEMORY_ARBITER gives the name to show for the person, who is "the person" without it.
 */
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { timeZoneOf } from "./days.ts";
import { drafts } from "./aidr.ts";
import { review } from "./export-text.ts";
import { openModels, type Models } from "./models.ts";
import type { Item } from "./items.ts";
import { draftOf } from "./whole-file.ts";
import { openRecord } from "./open.ts";

/** Only into an empty folder, so nothing is overwritten and no older export is left among them. */
export async function exportTo(
  folder: string,
  items: readonly Item[],
  arbiter?: string,
): Promise<number> {
  await mkdir(folder, { recursive: true });
  if ((await readdir(folder)).length) throw new Error(`${folder} is not empty.`);
  const documents = [];
  let models: Models | undefined;
  for (const draft of drafts(items, arbiter, timeZoneOf())) {
    models ??= await openModels();
    documents.push(draft.render(await review(models, draft.passages)));
  }
  for (const { file, markdown } of documents) {
    const path = join(folder, file);
    const draft = await draftOf(path, markdown, { mode: 0o666 });
    if (!(await draft.create()))
      throw Object.assign(new Error(`${path} already exists.`), { code: "EEXIST", path });
  }
  return documents.length;
}

if (import.meta.main) {
  const [folder] = process.argv.slice(2);
  if (!folder) {
    console.error("Give the folder to write to, new or empty.");
    process.exit(1);
  }
  const items = await openRecord().items({ requireComplete: true });
  const count = await exportTo(folder, items, process.env.GROVEMEMORY_ARBITER);
  console.log(`Wrote ${count} records to ${folder}.`);
}

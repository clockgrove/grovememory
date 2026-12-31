import { join } from "node:path";
import { lstat, rmdir, rm } from "node:fs/promises";
import { momentOf, timeZoneOf } from "./days.ts";
import { forgetHistory, historyFile, historyFolder } from "./history-store.ts";
import { projectName } from "./items.ts";
import { folderIn } from "./open.ts";

export function eraseHistory(args: string[]) {
  const [scope, given, ...more] = args;
  if (!given?.trim() || more.length) throw new Error("Give one history scope and value.");
  let value = given;
  if (scope === "before") {
    const date = new Date(given);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(given) ||
      !Number.isFinite(date.getTime()) ||
      !date.toISOString().startsWith(given)
    )
      throw new Error("Give a day as YYYY-MM-DD.");
    value = momentOf(given, timeZoneOf());
  } else if (scope === "project" || scope === "exclude") {
    value = projectName(given);
    if (!value) throw new Error("Give a project name.");
  } else if (scope !== "session") throw new Error("Choose session, project, before or exclude.");
  const count = forgetHistory(folderIn(process.env), scope, value);
  console.log(`Removed ${count} local history entries.`);
}

export async function deleteHistory(record: string) {
  const folder = historyFolder(record);
  const info = await lstat(folder).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return;
  if (!info.isDirectory()) throw new Error("Expected a session history folder.");
  const path = historyFile(record);
  for (const suffix of ["-journal", ""]) await rm(path + suffix, { force: true });
  await rm(join(folder, "history.gate"), { force: true });
  await rm(join(folder, "history.service"), { force: true });
  try {
    await rmdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

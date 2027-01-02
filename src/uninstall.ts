import { openCodeInstructions } from "./opencode-setup.ts";
import { piInstructions } from "./pi-roam-setup.ts";
import { piExtension } from "./pi-setup.ts";
import { antigravityRules, antigravityServer } from "./antigravity-setup.ts";
import { statSync } from "node:fs";
import { bytes } from "./folder-size.ts";
import { modelsDir } from "./rerank-config.ts";
import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { quote } from "./session-help.ts";
import { parseArgs } from "node:util";
import { eraseLines } from "./brief.ts";
import { historyFolder } from "./history-store.ts";
import { deleteHistory } from "./erase-history.ts";
import { onlyFeeder } from "./feed.ts";
import { removeRule } from "./codex-rules.ts";
import { agents } from "./agents.ts";
import { hook, save, settings, uninstallFlags } from "./installation.ts";
import { folderIn, openRecord } from "./open.ts";
import { openUsage } from "./open-usage.ts";
import { eraseWords } from "./search-words.ts";
import { parts } from "./parts.ts";
import { openSearch } from "./search.ts";
import { service } from "./service.ts";

function present(folder: string) {
  const info = statSync(folder, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error(`Expected a folder at ${folder}`);
  return !!info;
}

async function deleteRecord() {
  const folder = folderIn(process.env);
  const hasRecord = present(folder);
  const lock = hasRecord ? onlyFeeder(folder) : undefined;
  if (hasRecord && !lock) throw new Error("Stop the other feeder before deleting the record.");

  const failures: string[] = [];
  async function clear(name: string, remove: () => Promise<void>) {
    try {
      await remove();
    } catch (error) {
      failures.push(`Could not clear ${name}: ${error instanceof Error ? error.message : error}`);
    }
  }

  let erased = false;
  try {
    await clear("session history", () => deleteHistory(folder));
    await clear("saved search words", async () => {
      const usage = openUsage("feeder");
      if (usage) await eraseWords(usage.storage);
    });
    await clear("briefs", () => eraseLines(folderIn(process.env, "GROVEMEMORY_BRIEF_DIR"), "all"));
    if (lock) {
      await clear("record", async () => {
        const record = openRecord();
        const ids = (await record.items({ requireComplete: true })).map((item) => item.id);
        await record.erase(ids);
        erased = ids.length > 0;
      });
    }
    await clear("search index", async () => {
      if (!present(folderIn(process.env, "GROVEMEMORY_INDEX_DIR"))) return;
      console.log("Clearing the search index may download search models (about 260 MB).");
      console.warn = () => {}; // what the search library remarks on the machine
      const search = await openSearch();
      try {
        if (!(await search.erase([])))
          throw new Error("Copies remain. Run uninstall --delete-record again.");
      } finally {
        await search.close();
      }
    });
  } finally {
    lock?.release();
  }
  if (failures.length) throw new Error(failures.join("\n"));
  return erased ? "Record erased." : "No record items to erase.";
}

async function remaining(rule?: string) {
  console.log("What remains:");
  console.log("Agents that are open keep their hooks until you quit them.");
  console.log(
    "Claude Code plugin: /plugin uninstall grovememory@grovememory, then /plugin marketplace remove grovememory",
  );
  console.log(
    "Codex plugin: codex plugin remove grovememory@grovememory && codex plugin marketplace remove grovememory",
  );
  console.log(
    "Copilot CLI plugin: copilot plugin uninstall grovememory && copilot plugin marketplace remove grovememory",
  );
  console.log("npm package: npm uninstall --global @clockgrove/grovememory");
  if (rule) console.log("Codex rules file, changed since setup wrote it: rm -i -- " + quote(rule));
  for (const [name, folder] of [
    ["Settings and keys", settings],
    ["Optional packages", parts],
    ["Better ordering", modelsDir],
    [
      "Search models",
      process.env.GROVEINDEX_MODELS ?? join(process.env.GROVEINDEX_STATE!, "models"),
    ],
    ["Usage data", process.env.GROVEMEMORY_USAGE_DIR],
    ["Briefs", process.env.GROVEMEMORY_BRIEF_DIR],
    ["Cache", process.env.GROVEMEMORY_CACHE_DIR],
    ["Search index", process.env.GROVEMEMORY_INDEX_DIR],
    ["Session history", historyFolder(folderIn(process.env))],
    ["Record", process.env.GROVEMEMORY_DIR],
  ] as const) {
    if (!folder) continue;
    let size = "size unavailable";
    try {
      const info = await lstat(folder);
      if (!info.isDirectory() && !info.isSymbolicLink()) continue;
      size = await bytes(folder).then(
        (n) => n + " bytes",
        () => "size unavailable",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
    }
    const when = folder === settings ? ", after removing the plugin" : "";
    console.log(`${name} (${size})${when}: rm -ri -- ${quote(resolve(folder))}`);
  }
  const [, extra] = uninstallFlags();
  if (extra)
    console.log(`After removing the plugin, remove its default flag: rm -i -- ${quote(extra)}`);
  if (process.platform === "linux")
    console.log(
      "Linux lingering lets user services run after logout. If no other service needs it: loginctl disable-linger",
    );
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { "delete-record": { type: "boolean" } } });
  async function attempt(action: string, run: () => Promise<unknown>) {
    try {
      await run();
    } catch (error) {
      console.error(`Could not ${action}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
  for (const flag of uninstallFlags()) await attempt("silence the plugin", () => save(flag, ""));
  let rule: string | undefined;
  await attempt("remove the GroveMemory Codex rule", async () => {
    rule = await removeRule();
  });
  await attempt("remove the OpenCode instructions", () => openCodeInstructions("remove"));
  await attempt("remove Pi Roam search instructions", () => piInstructions("remove"));
  await attempt("remove the Pi search extension", () => piExtension("remove", settings));
  await attempt("remove the Antigravity rules", () => antigravityRules("remove"));
  await attempt("remove the Antigravity MCP server", () => antigravityServer("remove"));
  for (const agent of agents)
    await attempt("remove the managed " + agent.name + " hook", () => hook(agent, "remove"));
  await attempt("remove the service (it may still run, retry grovememory service remove)", () =>
    service("remove"),
  );
  if (values["delete-record"])
    await attempt("delete the record", async () => console.log(await deleteRecord()));
  else console.log("Record kept.");
  await remaining(rule);
}

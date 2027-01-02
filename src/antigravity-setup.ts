import { lstat, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { cli, environment, read, save, settings } from "./installation.ts";
import { pastInputs } from "./past-tools.ts";

const gemini = join(homedir(), ".gemini");
const serverFile = join(gemini, "config", "mcp_config.json");
const permissionsFile = join(gemini, "antigravity-cli", "settings.json");
const rules = Object.keys(pastInputs).map((name) => `mcp(grovememory/${name})`);

async function document<T>(file: string, schema: z.ZodType<T>) {
  const link = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const path = link?.isSymbolicLink() ? await realpath(file) : file;
  const original = await read(path);
  let data: T;
  try {
    data = schema.parse(JSON.parse(original?.trim() || "{}"));
  } catch {
    throw new Error("Invalid settings in " + file);
  }
  return {
    data,
    write: async () =>
      save(
        path,
        JSON.stringify(data, null, 2) + "\n",
        original === undefined ? 0o600 : (await stat(path)).mode & 0o777,
      ),
  };
}

export async function antigravityServer(mode: "install" | "check" | "remove") {
  const config = await document(
    serverFile,
    z.looseObject({ mcpServers: z.looseObject({}).default({}) }),
  );
  const servers = config.data.mcpServers;
  const current = servers.grovememory;
  const owned = z
    .looseObject({ env: z.looseObject({ GROVEMEMORY_ANTIGRAVITY_MANAGED: z.literal("1") }) })
    .safeParse(current).success;
  const wanted = {
    command: process.execPath,
    args: [cli, "stdio"],
    env: { ...environment, GROVEMEMORY_ANTIGRAVITY_MANAGED: "1" },
  };
  const ready = isDeepStrictEqual(current, wanted);
  if (mode === "remove") {
    if (owned) {
      delete servers.grovememory;
      await config.write();
    }
  } else if (mode === "install" && !ready) {
    if (current !== undefined && !owned)
      throw new Error("Another server is named grovememory in " + serverFile);
    servers.grovememory = wanted;
    await config.write();
  }
  return ready;
}

const permissions = () =>
  document(
    permissionsFile,
    z.looseObject({
      permissions: z
        .looseObject({ allow: z.array(z.unknown()).default([]) })
        .default({ allow: [] }),
    }),
  );

export async function antigravityRules(
  mode: "install" | "check" | "remove",
  ask?: (prompt: string) => Promise<string>,
) {
  if (mode === "install" && !ask) return;
  const receipt = join(settings, "antigravity-rules.json");
  const saved = await read(receipt);
  if (mode === "remove" && !saved) return;
  const added = z
    .array(z.string())
    .parse(JSON.parse(saved ?? "[]"))
    .filter((rule) => rules.includes(rule));
  const config = await permissions();
  const allow = config.data.permissions.allow;
  if (mode === "remove") {
    let changed = false;
    for (const rule of added) {
      const index = allow.indexOf(rule);
      if (index < 0) continue;
      allow.splice(index, 1);
      changed = true;
    }
    if (changed) await config.write();
    await rm(receipt, { force: true });
    return;
  }
  const missing = rules.filter((rule) => !allow.includes(rule));
  if (mode === "check") {
    console.log(
      `Antigravity optional search rules: ${rules.length - missing.length} of ${rules.length}.`,
    );
    return;
  }
  if (!ask || !missing.length) return;
  console.log("Optional Antigravity rules for " + permissionsFile + ":\n" + missing.join("\n"));
  if (
    !/^(yes|y)$/i.test(
      await ask("May Antigravity CLI search GroveMemory without asking each time? [y/N]"),
    )
  )
    return;
  // Keep edits made while the question was open, including rules the owner added.
  const latest = await permissions();
  const list = latest.data.permissions.allow;
  const insert = missing.filter((rule) => !list.includes(rule));
  if (!insert.length) return;
  list.push(...insert);
  await save(
    receipt,
    JSON.stringify([...new Set([...added.filter((rule) => allow.includes(rule)), ...insert])]) +
      "\n",
  );
  await latest.write();
  return true;
}

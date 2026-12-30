/** Opens the events' folder on this machine. It loads little, as the hook runs it for every event. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { LocalFolder } from "./storage.ts";
import { type Source, Usage } from "./usage.ts";

/** Only deliveries and judgements need it. Most hook invocations do neither. */
let version: string | undefined;
function program() {
  if (version) return version;
  const hash = createHash("sha256");
  const root = import.meta.dirname;
  const extension = extname(import.meta.filename);
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" }).sort()) {
    if (path.endsWith(extension))
      hash
        .update(path)
        .update("\0")
        .update(readFileSync(join(root, path)))
        .update("\0");
  }
  version = hash.digest("hex");
  return version;
}

/** The events in the folder GROVEMEMORY_USAGE_DIR names. Undefined when it is not set: none are kept. */
export function openUsage(source: Source, env: NodeJS.ProcessEnv = process.env): Usage | undefined {
  const { GROVEMEMORY_USAGE_DIR: folder } = env;
  if (!folder) return undefined;
  if (!isAbsolute(folder))
    throw new Error("Set GROVEMEMORY_USAGE_DIR to the full path of the events' folder.");
  return new Usage(new LocalFolder(folder), source, program);
}

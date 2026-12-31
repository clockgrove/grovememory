import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { VERSION } from "./version.ts";

export const parts = join(homedir(), ".grovememory", "parts");
export const packed = import.meta.filename.endsWith(".js");
type Part = "decisions" | "deploy";
const dist = join(import.meta.dirname, "..");
const project = (part: Part) => join(dist, "parts", part);
export const release = (part: Part) => join(parts, part, VERSION);
const description = {
  decisions: "GroveIndex and its dependencies for decisions (about 1 GB on disk)",
  deploy: "Wrangler, Cloudflare, GroveIndex and their dependencies (about 1.3 GB on disk)",
};

export const serviceVersion = join(parts, "decisions", ".service-version");

export async function decisionIndex() {
  const file = "dist/src/local-index.js";
  const current = join(release("decisions"), file);
  if (existsSync(current)) return current;
  // A global update can precede setup, and a failed download leaves the service pinned.
  const version = await read(serviceVersion).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (version && /^[a-zA-Z0-9][a-zA-Z0-9.+-]*$/.test(version)) {
    const previous = join(parts, "decisions", version, file);
    if (existsSync(previous)) return previous;
  }
  throw new Error("Decisions packages are missing. Run grovememory setup.");
}

export async function reportReleases(part: Part) {
  const folder = join(parts, part);
  const entries = await readdir(folder, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const releases = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
  for (const { name } of releases) {
    if (name !== VERSION) console.log("Other " + part + " release: " + join(folder, name));
  }
  return releases.length > 0;
}

type Lock = {
  packages: Record<
    string,
    {
      version: string;
      integrity: string;
      optional?: boolean;
      os?: string[];
      cpu?: string[];
      libc?: string[];
    }
  >;
};
const read = (file: string) => readFile(file, "utf8");

// npm's hidden lock records which platform-specific optional packages were installed.
export async function problem(part: Part, folder = release(part)): Promise<string | undefined> {
  let current = part as string;
  try {
    const lock = await read(join(project(part), "package-lock.json"));
    if (
      lock !== (await read(join(folder, "package-lock.json"))) ||
      !existsSync(join(folder, "dist/src/grovememory.js")) ||
      (await read(join(folder, "dist/src/version.js"))) !==
        (await read(join(dist, "src/version.js")))
    )
      return part;
    const { packages }: Lock = JSON.parse(lock);
    const installed: Lock = JSON.parse(await read(join(folder, "node_modules/.package-lock.json")));
    for (const [path, expected] of Object.entries(packages)) {
      if (!path) continue;
      const actual = installed.packages[path];
      if (!actual && expected.optional) {
        // npm can silently drop a native binary on a failed download.
        if (!expected.os?.includes(process.platform) || !expected.cpu?.includes(process.arch))
          continue;
        if (expected.libc) {
          const { header } = process.report.getReport() as {
            header: { glibcVersionRuntime?: string };
          };
          if (!expected.libc.includes(header.glibcVersionRuntime ? "glibc" : "musl")) continue;
        }
      }
      current = path.slice("node_modules/".length);
      if (
        actual?.integrity !== expected.integrity ||
        JSON.parse(await read(join(folder, path, "package.json"))).version !== expected.version
      )
        return current;
    }
  } catch {
    return current;
  }
}

export async function prepare(part: Part) {
  if (!packed || !(await problem(part))) return;
  const parent = join(parts, part);
  const target = release(part);
  console.error("Fetching " + description[part] + " with npm.");
  let stage: string | undefined;
  try {
    await mkdir(parent, { recursive: true, mode: 0o700 });
    stage = await mkdtemp(join(parent, ".install-"));
    await cp(project(part), stage, { recursive: true });
    const result = spawnSync(
      "npm",
      ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--include=optional"],
      {
        cwd: stage,
        stdio: ["ignore", 2, 2],
        env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: "skip" },
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("npm ci failed");
    await cp(dist, join(stage, "dist"), { recursive: true });
    const bad = await problem(part, stage);
    if (bad) throw new Error(bad + " is missing or has the wrong version");
    // Never touch a running release while npm is working. Only replace a damaged copy.
    const backup = stage + "-damaged";
    if (existsSync(target)) {
      if (!(await problem(part))) return;
      await rename(target, backup);
    }
    try {
      await rename(stage, target);
    } catch (error) {
      if (!existsSync(target) && existsSync(backup)) await rename(backup, target);
      if (await problem(part)) throw error;
    }
    await rm(backup, { recursive: true, force: true });
  } catch (error) {
    const command = part === "decisions" ? "setup" : "deploy";
    throw new Error(
      "Could not install " +
        part +
        ": " +
        (error as Error).message +
        ". Run grovememory " +
        command +
        " again.",
    );
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
  }
}

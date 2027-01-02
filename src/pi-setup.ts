import { glob, lstat, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { piHome, piSessions } from "./pi.ts";
import { decisionsOff } from "./search-only.ts";
import { sessionHelp } from "./session-help.ts";

export async function detectPi(works: (command: string, ...args: string[]) => boolean) {
  for (const folder of [piHome(), piSessions()])
    if ((await stat(folder).catch(() => undefined))?.isDirectory()) return true;
  return works("pi", "--version");
}

export async function checkPiLogs() {
  const { historyHeader } = await import("./logs.ts");
  const cwd = piSessions();
  let known = true;
  for await (const file of glob("*/*.jsonl", { cwd })) {
    if (!(await historyHeader(join(cwd, file), "pi"))) known = false;
  }
  return known;
}

function extension(settings: string) {
  const help = sessionHelp(settings, true).replace(decisionsOff, "Pi has search only.");
  return `// Installed by grovememory setup.
export default function grovememory(pi) {
  pi.on("input", (event, ctx) => {
    if (ctx.mode === "tui" && event.source === "extension")
      pi.appendEntry("grovememory-unattended", { mode: ctx.mode, source: event.source });
  });
  pi.on("before_agent_start", (event, ctx) => {
    if (ctx.mode !== "tui")
      pi.appendEntry("grovememory-unattended", { mode: ctx.mode });
    return { systemPrompt: event.systemPrompt + "\\n\\n" + ${JSON.stringify(help)} };
  });
}
`;
}

export async function piExtension(mode: "check" | "install" | "remove", settings: string) {
  const path = join(piHome(), "extensions", "grovememory.ts");
  const expected = extension(settings);
  const current = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (current) {
    if (!current.isFile() || (await readFile(path, "utf8")) !== expected) {
      if (mode === "remove") return false;
      throw new Error("Leaving an existing or edited Pi extension alone at " + path);
    }
    if (mode === "remove") await unlink(path);
    return true;
  }
  if (mode === "install") {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, expected, { flag: "wx", mode: 0o600 });
  }
  return false;
}

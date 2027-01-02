import { glob, lstat, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hash } from "./history-info.ts";
import { writeWhole } from "./whole-file.ts";
import { piHome, piSessions, piPatterns } from "./pi.ts";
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
  for await (const file of glob(piPatterns("*.jsonl"), { cwd })) {
    if (!(await historyHeader(join(cwd, file), "pi"))) known = false;
  }
  return known;
}

const marker = "// Installed by grovememory setup.";
function template(help: string, legacy = false) {
  return `${marker}
export default function grovememory(pi) {
  pi.on("input", (event, ctx) => {
    if (${legacy ? 'ctx.mode === "tui"' : '(ctx.mode === "tui" || ctx.mode === "rpc")'} && event.source === "extension")
      pi.appendEntry("grovememory-unattended", { mode: ctx.mode, source: event.source });
  });
  pi.on("before_agent_start", (event, ctx) => {
    if (${legacy ? 'ctx.mode !== "tui"' : 'ctx.mode === "print" || ctx.mode === "json"'})
      pi.appendEntry("grovememory-unattended", { mode: ctx.mode });
    return { systemPrompt: event.systemPrompt + "\\n\\n" + ${JSON.stringify(help)} };
  });
}
`;
}

function signed(body: string) {
  return body + "// grovememory sha256 " + hash(body) + "\n";
}

function installed(text: string) {
  if (!text.startsWith(marker + "\n")) return false;
  const end = text.lastIndexOf("// grovememory sha256 ");
  if (end >= 0) return text === signed(text.slice(0, end));
  // The original unsigned template varied only in its JSON string literal.
  const literal = /return \{ systemPrompt: event.systemPrompt .*? \+ (".*") \};/.exec(text)?.[1];
  if (!literal) return false;
  try {
    return text === template(JSON.parse(literal), true);
  } catch {
    return false;
  }
}

export async function piExtension(mode: "check" | "install" | "remove", settings: string) {
  const path = join(piHome(), "extensions", "grovememory.ts");
  const expected = signed(
    template(sessionHelp(settings, true).replace(decisionsOff, "Pi has search only.")),
  );
  const current = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (current) {
    const text = current.isFile() ? await readFile(path, "utf8") : "";
    if (!installed(text)) {
      if (mode === "remove") return false;
      throw new Error("Leaving an existing or edited Pi extension alone at " + path);
    }
    if (mode === "remove") {
      await unlink(path);
      return true;
    }
    if (text === expected) return true;
    if (mode === "install") await writeWhole(path, expected);
    return false;
  }
  if (mode === "install") {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, expected, { flag: "wx", mode: 0o600 });
  }
  return false;
}

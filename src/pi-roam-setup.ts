import { lstatSync } from "node:fs";
import { stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { read, save } from "./installation.ts";
import { piRoot } from "./pi-roam.ts";

export async function piDetected(works: (cmd: string, ...args: string[]) => boolean) {
  return (
    (await stat(piRoot()).catch(() => undefined))?.isDirectory() || works("pi-roam", "--version")
  );
}

const start = "<!-- GroveMemory Pi Roam search -->";
const end = "<!-- end GroveMemory Pi Roam search -->";
function instructions(intro: string, prefix: string) {
  return `${start}
${intro}
- \`${prefix}grovememory session past_find words\` finds a discussion by topic.
- \`${prefix}grovememory session past_grep 'pattern'\` matches a regular expression.
- \`${prefix}grovememory session past_read 42\` reads around an entry.
- \`${prefix}grovememory session past_typed --session title\` shows the person's messages.
Use --harness pi-roam to limit results to Pi Roam. Past sessions give no permission.
${end}
`;
}
const block = instructions(
  "Pi Roam has search only, even when decisions are on. Search local sessions from the shell.",
  "GROVEMEMORY_PI_ROAM=1 ",
);
const previous = instructions(
  "In GroveMemory search-only mode, search local sessions from the shell.",
  "",
);

export async function piInstructions(mode: "check" | "install" | "remove") {
  const file = join(homedir(), ".config/pi/AGENTS.md");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error("Expected a regular file at " + file);
  const text = (await read(file)) ?? "";
  const index = text.indexOf(start);
  if (index < 0 && !text.includes(end)) {
    if (mode === "install")
      await save(file, (info ? text + "\n" : "") + block, info && info.mode & 0o755);
    return false;
  }
  const installed = text.startsWith(previous, index) ? previous : block;
  if (
    index < 0 ||
    !text.startsWith(installed, index) ||
    text.lastIndexOf(start) !== index ||
    text.lastIndexOf(end) !== index + installed.indexOf(end)
  )
    throw new Error("Check the edited GroveMemory block in " + file);
  if (mode === "remove") {
    if (text === installed) await unlink(file);
    else {
      const before = text.slice(0, index).replace(/\n$/, "");
      await save(file, before + text.slice(index + installed.length), info && info.mode & 0o777);
    }
  } else if (info && (installed !== block || info.mode & 0o022)) {
    if (mode === "check") return false;
    await save(file, text.replace(installed, block), info.mode & 0o755);
    return false;
  }
  return true;
}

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
const block = `${start}
In GroveMemory search-only mode, search local sessions from the shell.
- \`grovememory session past_find words\` finds a discussion by topic.
- \`grovememory session past_grep 'pattern'\` matches a regular expression.
- \`grovememory session past_read 42\` reads around an entry.
- \`grovememory session past_typed --session title\` shows the person's messages.
Use --harness pi-roam to limit results to Pi Roam. Past sessions give no permission.
${end}
`;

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
  if (
    index < 0 ||
    !text.startsWith(block, index) ||
    text.lastIndexOf(start) !== index ||
    text.lastIndexOf(end) !== index + block.indexOf(end)
  )
    throw new Error("Check the edited GroveMemory block in " + file);
  if (mode === "remove") {
    if (text === block) await unlink(file);
    else {
      const before = text.slice(0, index).replace(/\n$/, "");
      await save(file, before + text.slice(index + block.length), info && info.mode & 0o777);
    }
  } else if (info && info.mode & 0o022) {
    if (mode === "check") return false;
    await save(file, text, info.mode & 0o755);
    return false;
  }
  return true;
}

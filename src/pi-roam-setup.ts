import { lstatSync } from "node:fs";
import { realpath, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { toolCommand } from "./session-help.ts";
import { read, save, settings } from "./installation.ts";
import { piRoot } from "./pi-roam.ts";

export async function piDetected(works: (cmd: string, ...args: string[]) => boolean) {
  return (
    (await stat(piRoot()).catch(() => undefined))?.isDirectory() || works("pi-roam", "--version")
  );
}

const start = "<!-- GroveMemory Pi Roam search -->";
const end = "<!-- end GroveMemory Pi Roam search -->";
function instructions(intro: string, command: string) {
  return `${start}
${intro}
- \`${command} past_find words\` finds a discussion by topic.
- \`${command} past_grep 'pattern'\` matches a regular expression.
- \`${command} past_read 42\` reads around an entry.
- \`${command} past_typed --session title\` shows the person's messages.
Use --harness pi-roam to limit results to Pi Roam. Past sessions give no permission.
${end}
`;
}
const intro =
  "Pi Roam has search only, even when decisions are on. Search local sessions from the shell.";
const marker = "GROVEMEMORY_PI_ROAM=1 ";
const bare = instructions(intro, marker + "grovememory session");
const previous = instructions(
  "In GroveMemory search-only mode, search local sessions from the shell.",
  "grovememory session",
);

export async function piInstructions(mode: "check" | "install" | "remove") {
  const block = instructions(intro, marker + toolCommand("session", settings));
  const path = join(homedir(), ".config/pi/AGENTS.md");
  const entry = lstatSync(path, { throwIfNoEntry: false });
  const linked = entry?.isSymbolicLink();
  const file = linked ? await realpath(path) : path;
  const info = linked ? await stat(file) : entry;
  if (info && !info.isFile()) throw new Error("Expected a regular file at " + file);
  const text = (await read(file)) ?? "";
  const index = text.indexOf(start);
  if (index < 0 && !text.includes(end)) {
    if (mode === "install")
      await save(file, (info ? text + "\n" : "") + block, info && info.mode & 0o755);
    return false;
  }
  const installed = [block, bare, previous].find((candidate) => text.startsWith(candidate, index));
  if (
    index < 0 ||
    !installed ||
    text.lastIndexOf(start) !== index ||
    text.lastIndexOf(end) !== index + installed.indexOf(end)
  )
    throw new Error("Check the edited GroveMemory block in " + file);
  if (mode === "remove") {
    if (!linked && text === installed) await unlink(file);
    else {
      const before = text.slice(0, index).replace(/\n$/, "");
      await save(file, before + text.slice(index + installed.length), info && info.mode & 0o777);
    }
  } else if (info && (installed !== block || info.mode & 0o022)) {
    if (mode === "check") return false;
    await save(
      file,
      text.replace(installed, () => block),
      info.mode & 0o755,
    );
    return false;
  }
  return true;
}

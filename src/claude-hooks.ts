// Also runs from the plugin cache, where no npm dependencies are installed.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import type { HookInput } from "./hook.ts";

type Group = { matcher?: string; hooks?: { type: string; command?: string }[] };

// Recognize the documented commands, including quoted paths and environment
// prefixes. A mention in another command's arguments isn't a registration.
function manual(command: string) {
  const words = command.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g) ?? [];
  if (words[0] === "env") words.shift();
  while (words[0]?.includes("=")) words.shift();
  const path = () => {
    const raw = words.shift() ?? "";
    const value = raw.replace(/^['"]|['"]$/g, "");
    if (raw.startsWith("'")) return value;
    const home = process.env.HOME || homedir();
    if (raw.startsWith("~/")) return join(home, value.slice(2));
    return value.replace(/^\$(?:HOME|\{HOME\})(?=\/)/, () => home);
  };
  const executable = basename(path());
  if (executable === "grovememory") return words[0] === "hook";
  if (executable !== "node") return false;
  while (words[0]?.startsWith("-")) {
    const option = words.shift();
    if (option === "--") break;
    if (!option || /^(?:-|-[ep]|--eval|--print|--run)$/.test(option)) return false;
    if (
      /^(?:-r|--require|--import|--loader|--experimental-loader|--env-file|--conditions|-C)$/.test(
        option,
      )
    )
      words.shift();
  }
  const script = path();
  if (/^grovememory\.[jt]s$/.test(basename(script))) return words[0] === "hook";
  return basename(script) === "hook.ts" && existsSync(join(dirname(script), "grovememory.ts"));
}

function registered(file: string, input: HookInput, includeManaged: boolean) {
  if (!existsSync(file)) return false;
  try {
    const groups: Group[] =
      JSON.parse(readFileSync(file, "utf8")).hooks?.[input.hook_event_name] ?? [];
    return groups.some(({ matcher, hooks }) => {
      if (matcher && matcher !== "*" && input.source && !new RegExp(matcher).test(input.source))
        return false;
      return hooks?.some(({ type, command = "" }) => {
        if (type !== "command") return false;
        if (command.startsWith("GROVEMEMORY_MANAGED=1 ")) return includeManaged;
        return manual(command);
      });
    });
  } catch {
    return false;
  }
}

// Prefer the owner's command, which can carry custom log folders and settings.
// Decide before looking, so order and the interval between compactions don't matter.
export function alreadyHandled(input: HookInput, includeManaged: boolean) {
  const user = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const project = join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), ".claude");
  return [
    join(user, "settings.json"),
    join(project, "settings.json"),
    join(project, "settings.local.json"),
  ].some((file) => registered(file, input, includeManaged));
}

if (import.meta.main) {
  const raw = await text(process.stdin);
  const input: HookInput = JSON.parse(raw);
  if (input.agent_id || alreadyHandled(input, true)) process.exit();
  const settings =
    process.env.GROVEMEMORY_CONFIG_DIR || join(homedir(), ".grovememory", "settings");
  if (existsSync(join(settings, "uninstalled"))) process.exit();
  const hint = () => {
    if (input.hook_event_name === "SessionStart" && !existsSync(join(settings, "off")))
      console.log(
        JSON.stringify({
          systemMessage: "GroveMemory needs setup. Run /grovememory:grovememory-setup.",
        }),
      );
  };
  if (!existsSync(join(settings, "feeder.json"))) hint();
  else {
    const result = spawnSync("grovememory", ["hook"], {
      input: raw,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") hint();
    else if (result.error) throw result.error;
    else process.exitCode = result.status ?? 1;
  }
}

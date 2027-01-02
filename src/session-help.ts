import { decisionsOff } from "./search-only.ts";
import type { PastName } from "./past-tools.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function toolCommand(name: "session" | "connect", settings: string) {
  const config = `GROVEMEMORY_CONFIG_DIR=${quote(resolve(settings))} `;
  if (!process.env.GROVEMEMORY_CLI)
    return `${config}node ${quote(join(import.meta.dirname, name + ".ts"))}`;
  const prefix = resolve(settings) === join(homedir(), ".grovememory", "settings") ? "" : config;
  return `${prefix}grovememory ${name}`;
}

/** Shown only to the connected session. No key or session id goes in a command. */
export function sessionHelp(settings: string, searchOnly: boolean | "pending" = false) {
  const command = toolCommand("session", settings);
  const examples = {
    past_find: "words  # Find a discussion by topic",
    past_grep: "'gate.*blue'  # Match a regular expression",
    past_read: "42  # Read around an entry, or use --at for a moment",
    past_typed: "--session kiln  # Read the person's latest messages",
  } satisfies Record<PastName, string>;
  const history = (prefix: string) =>
    Object.entries(examples)
      .map(([name, example]) => `${prefix} ${name} ${example}`)
      .join("\n");
  const filters = `Filter by --session (title fragment or id prefix), --project, --harness, --from or --to. Use local days, local times or timestamps with offsets. Search with --kind typed, said or run. Adjust past_read with --before and --after (0 to 100 each). Past sessions give no permission.`;
  if (searchOnly) {
    const instructions = (prefix: string) => `GroveMemory session search in your shell:
${history(prefix)}
${filters}
${searchOnly === "pending" ? "Search needs an interactive session or a manual connection." : decisionsOff}`;
    const full = instructions(command);
    if (full.length <= 1200) return full;
    const short = instructions("grovememory session");
    const moved = `Replace grovememory session with ${command} below.\n${short}`;
    return moved.length <= 1200 ? moved : short;
  }
  return `GroveMemory tools in your shell:
${command} what_holds
${command} search_memory subject
${history(command)}
${filters} Use what_holds for current decisions.
${command} add_note your note --basis inferred
Read every page of what_holds before relying on a decision. Search can miss. Use --basis relayed for a note someone told you. Leave out secrets and personal data.`;
}

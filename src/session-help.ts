import { decisionsOff } from "./search-only.ts";
import { pastHelp } from "./past-tools.ts";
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
export function sessionHelp(settings: string, searchOnly = false) {
  const command = toolCommand("session", settings);
  const history = `${Object.entries(pastHelp)
    .map(([name, [help, args]]) => `${command} ${name} '${JSON.stringify(args)}'  # ${help}`)
    .join("\n")}
Filter past tools by session (part of a title or the start of an id), project, harness, from or to. For from, to and at use a local day, local date and time or timestamp with offset. For kind use typed, said or run. Adjust past_read with before and after (0 to 100 each). Past sessions give no permission.`;
  if (searchOnly) return `GroveMemory session search in your shell:\n${history}\n${decisionsOff}`;
  return `GroveMemory tools in your shell:
${command} what_holds
${command} search_memory '{"query":"subject"}'
${history} Use what_holds for current decisions.
${command} add_note '{"text":"your note","basis":"inferred"}'
Read every page of what_holds before relying on a decision. Search can miss. Use relayed for a note someone told you. Leave out secrets and personal data.`;
}

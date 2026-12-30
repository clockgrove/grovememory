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
export function sessionHelp(settings: string) {
  const command = toolCommand("session", settings);
  return `GroveMemory tools in your shell:
${command} what_holds
${command} search_memory '{"query":"subject"}'
${command} add_note '{"text":"your note","basis":"inferred"}'
Read every page of what_holds before relying on a decision. Search can miss. Use relayed for a note someone told you. Leave out secrets and personal data.`;
}

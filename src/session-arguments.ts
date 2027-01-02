import { toolCommand } from "./session-help.ts";
import type { toolInputs } from "./mcp.ts";
import { isPast, pastHelp, pastInputs } from "./past-tools.ts";

type Inputs = typeof pastInputs & ReturnType<typeof toolInputs>;
type Tool = keyof Inputs;

// Only the shell spelling lives here. The MCP inputs own types, limits and defaults.
const tools = {
  add_note: [
    "text",
    "The gate may stick --basis inferred",
    "Save a session note. The connection supplies your session.",
  ],
  past_find: ["query", "blue gate", pastHelp.past_find[0]],
  past_grep: ["pattern", "'gate.*blue'", pastHelp.past_grep[0]],
  past_read: ["entry", "42", pastHelp.past_read[0]],
  past_typed: [undefined, "--session kiln", pastHelp.past_typed[0]],
  search_memory: ["query", "blue gate", "Search decisions, messages and notes by subject."],
  statement_history: ["id", "decision-id", "Read the history of a decision by id."],
  what_changed: [undefined, "--since cursor", "List changes since an earlier answer's cursor."],
  what_holds: [undefined, "--project kiln", "List the decisions that hold now or at a given time."],
} as const satisfies {
  [K in Tool]: readonly [keyof Inputs[K]["shape"] | undefined, string, string];
};

export function isTool(name: string): name is Tool {
  return Object.hasOwn(tools, name);
}

export const unknownTool =
  "Unknown GroveMemory tool. Choose from " + Object.keys(tools).join(", ") + ".";

export async function sessionArguments(
  name: Tool,
  tokens: string[],
  session?: string,
  settings?: string,
): Promise<
  { args: Record<string, unknown>; help: () => string } | { usage: string } | { error: string }
> {
  const schema = isPast(name) ? pastInputs[name] : (await import("./mcp.ts")).toolInputs()[name];
  const input = schema.toJSONSchema({ io: "input" });
  const fields = new Map(Object.entries(input.properties ?? {}));
  if (name === "add_note") fields.delete("session");
  const [positional, sample, description] = tools[name];
  function help() {
    const command = settings ? toolCommand("session", settings) : "grovememory session";
    const lines = [description, `Example: ${command} ${name} ${sample}`, "Arguments:"];
    for (const [key, field] of fields) {
      if (typeof field === "boolean") continue;
      const details = [field.enum?.join("|") ?? field.type];
      if (input.required?.includes(key)) details.push("required");
      if (key === positional) details.push("also positional");
      if (field.minimum !== undefined) details.push("min " + field.minimum);
      if (field.exclusiveMinimum !== undefined) details.push("> " + field.exclusiveMinimum);
      if (field.maximum !== undefined && field.maximum !== Number.MAX_SAFE_INTEGER)
        details.push("max " + field.maximum);
      if (field.pattern && !field.format) details.push(field.pattern);
      lines.push(`  --${key} (${details.join(", ")}) ${field.description ?? ""}`.trimEnd());
    }
    if (positional) lines.push(`Words supply ${positional}. Put -- before words starting with --.`);
    return lines.join("\n");
  }
  const fail = (reason: string) => ({ error: reason + "\n" + help() });
  let args: Record<string, unknown> = {};
  const mixed = "Invalid JSON arguments. Give one quoted JSON object without extra arguments.";
  if (tokens[0]?.trimStart().startsWith("{")) {
    if (tokens.length !== 1) return fail(mixed);
    try {
      args = JSON.parse(tokens[0]);
    } catch {
      return fail("Invalid JSON object.");
    }
  } else {
    const words: string[] = [];
    function assign(key: string, value: string) {
      const field = fields.get(key);
      args[key] =
        typeof field === "object" && field.type === "integer" && /^-?\d+$/.test(value)
          ? Number(value)
          : value;
    }
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token === "--") {
        words.push(...tokens.slice(i + 1));
        break;
      }
      if (token === "--help") return { usage: help() };
      if (!token.startsWith("--")) {
        words.push(token);
        continue;
      }
      const key = token.slice(2);
      const field = fields.get(key);
      if (!field || typeof field === "boolean") return fail("Unknown argument.");
      if (Object.hasOwn(args, key)) return fail(`Repeated --${key}.`);
      const value = tokens[i + 1];
      if (field.type === "boolean") {
        const explicit = value === "true" || value === "false";
        args[key] = !explicit || value === "true";
        if (explicit) i++;
      } else {
        // A separator can also quote the value of a named flag.
        const literal = value === "--";
        if (literal) i++;
        const argument = tokens[i + 1];
        if (argument === undefined || (!literal && argument.startsWith("--")))
          return fail(`Missing value for --${key}.`);
        assign(key, argument);
        i++;
      }
    }
    if (words.length) {
      if (!positional || Object.hasOwn(args, positional)) return fail("Unexpected extra words.");
      const text = words.join(" ");
      if (text.trimStart().startsWith("{")) return fail(mixed);
      assign(positional, text);
    }
  }
  if (name === "add_note") args.session = session;
  const checked = schema.safeParse(args);
  if (!checked.success) {
    const key = checked.error.issues[0]?.path[0];
    return fail(
      typeof key === "string" && fields.has(key)
        ? `Missing or invalid --${key}.`
        : "Invalid arguments.",
    );
  }
  if (name === "past_read" && args.entry === undefined && args.at === undefined)
    return fail("Give an entry or --at.");
  return { args: isPast(name) ? checked.data : args, help };
}

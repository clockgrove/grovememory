import { lstat, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createScanner, parseTree, type Node, type ParseError } from "jsonc-parser";
import { read, save, settings } from "./installation.ts";
import { decisionsOff } from "./search-only.ts";
import { sessionHelp } from "./session-help.ts";

const folder = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");

async function exists(path: string) {
  return lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function hasOpenCode(root: string) {
  return !!((await exists(root)) || (await exists(folder)));
}

// Delete only syntax tokens. Comments can occur on either side of every comma.
function remove(text: string, item: Node) {
  const siblings = item.parent!.children!;
  const previous = siblings[siblings.indexOf(item) - 1];
  const scanner = createScanner(text, true);
  scanner.setPosition(previous ? previous.offset + previous.length : item.offset);
  const tokens: [number, number][] = [];
  do {
    scanner.scan();
    tokens.push([scanner.getTokenOffset(), scanner.getPosition()]);
  } while (scanner.getPosition() < item.offset + item.length);
  scanner.scan();
  if (!previous && text[scanner.getTokenOffset()] === ",")
    tokens.push([scanner.getTokenOffset(), scanner.getPosition()]);
  for (const [start, end] of tokens.reverse()) text = text.slice(0, start) + text.slice(end);
  return text;
}

async function configuration(file: string) {
  const path = (await exists(file))?.isSymbolicLink() ? await realpath(file) : file;
  const original = await read(path);
  const text = original ?? "{}\n";
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true });
  const properties = root?.children?.filter((p) => p.children?.[0]?.value === "instructions") ?? [];
  const list = properties[0]?.children?.[1];
  if (
    errors.length ||
    root?.type !== "object" ||
    properties.length > 1 ||
    (list && (list.type !== "array" || list.children?.some((child) => child.type !== "string")))
  )
    throw new Error("Invalid OpenCode settings in " + file);
  return { file, path, original, text, root, properties, list };
}

export async function openCodeInstructions(mode: "install" | "check" | "remove") {
  const instructions = join(settings, "opencode.md");
  const receipt = join(settings, "opencode-install.json");
  const markdown =
    sessionHelp(settings, true).replace(decisionsOff, "OpenCode has search only.") + "\n";
  const current = await read(instructions);
  const saved = await read(receipt);
  if (mode === "remove" && !saved) return;
  const owned = saved ? JSON.parse(saved) : undefined;
  const jsonc = join(folder, "opencode.jsonc");
  const json = join(folder, "opencode.json");
  const preferred = await configuration(
    mode === "remove"
      ? owned.file === jsonc
        ? jsonc
        : json
      : (await exists(jsonc))
        ? jsonc
        : json,
  );
  const lower =
    mode !== "remove" && preferred.file === jsonc && !preferred.list
      ? await configuration(json)
      : undefined;
  const { file, path, original, text, root, properties, list } = lower?.list ? lower : preferred;
  if (mode === "install" && owned && owned.file !== file)
    throw new Error("OpenCode settings changed. Review " + file);
  const entry = list?.children?.find((child) => child.value === instructions);
  const ready = !!entry && current === markdown;
  if (mode === "check" || (mode === "install" && ready)) return ready;
  const write = async (next: string) =>
    save(path, next, original === undefined ? 0o600 : (await stat(path)).mode & 0o777);
  if (mode === "remove") {
    if (owned.reference && entry) {
      const next = remove(
        text,
        owned.property && list?.children?.length === 1 ? properties[0]! : entry,
      );
      if (owned.created && next === "{}\n" && path === file) await rm(file);
      else await write(next);
    }
    if (owned.markdown === current && current !== undefined) await rm(instructions);
    await rm(receipt);
    return;
  }
  if (current !== undefined && current !== owned?.markdown && current !== markdown)
    throw new Error("Review the existing instructions in " + instructions);
  await save(
    receipt,
    JSON.stringify({
      file,
      created: owned?.created ?? original === undefined,
      property: owned?.property || !list,
      reference: owned?.reference || !entry,
      markdown: current === undefined || owned?.markdown ? markdown : undefined,
    }),
  );
  if (current !== markdown) await save(instructions, markdown);
  if (!entry) {
    const target = list ?? root;
    const at = target.offset + 1;
    const value = list
      ? JSON.stringify(instructions)
      : '"instructions":' + JSON.stringify([instructions]);
    await write(text.slice(0, at) + value + (target.children?.length ? "," : "") + text.slice(at));
  }
  return ready;
}

import { createHash } from "node:crypto";
import { lstat, mkdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "smol-toml";
import { codex } from "./agents.ts";
import { read } from "./installation.ts";

const home = dirname(codex.file);
const file = join(home, "rules", "grovememory.rules");
const rule =
  '# Managed by GroveMemory\nprefix_rule(pattern = ["grovememory", "session"], decision = "allow")\n';

async function ruleStatus() {
  const info = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return "absent";
  return info.isFile() && (await read(file)) === rule ? "installed" : "conflict";
}

export async function offerRule(ask: (prompt: string) => Promise<string>) {
  const status = await ruleStatus();
  if (status === "conflict") console.log("Leaving the existing file alone: " + file);
  if (status !== "absent") return false;
  console.log("Optional Codex rule for " + file + ":\n" + rule);
  const answer = await ask(
    "May connected sessions run GroveMemory tools outside the sandbox without asking each time? [y/N]",
  );
  return /^(yes|y)$/i.test(answer);
}

export async function installRule() {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, rule, { flag: "wx", mode: 0o600 });
}

/** Removes the rule, or gives back the file that stays since the person changed it. */
export async function removeRule() {
  const status = await ruleStatus();
  if (status === "installed") {
    await unlink(file);
    await rmdir(dirname(file)).catch(() => {}); // it holds the person's other rules
  }
  return status === "conflict" ? file : undefined;
}

// Codex 0.180 normalizes a command handler, sorts keys and hashes its JSON
// (hooks/src/engine/discovery.rs hook_hash and config/src/fingerprint.rs).
type Handler = { command: string; timeout: number; additionalContextLimit: number; type: string };
function fingerprint(event: string, handler: Handler, matcher?: string) {
  const { additionalContextLimit, command, timeout, type } = handler;
  const identity = {
    event_name: event,
    hooks: [{ additionalContextLimit, async: false, command, timeout, type }],
    matcher,
  };
  return "sha256:" + createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

/** Whether Codex runs the GroveMemory hooks. */
export async function trusted() {
  const config = parse((await read(join(home, "config.toml"))) ?? "") as {
    hooks?: { state?: Record<string, { enabled?: boolean; trusted_hash?: string }> };
  };
  const state = config.hooks?.state;
  if (!state) return false;
  const groups: Record<string, { matcher?: string; hooks: Handler[] }[]> = JSON.parse(
    (await read(codex.file))!,
  ).hooks;
  return ["SessionStart", "UserPromptSubmit", codex.afterTools].every((name) => {
    const event = name.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase()).slice(1);
    return groups[name]?.some(({ matcher, hooks }, i) =>
      hooks.some((handler, j) => {
        if (handler.type !== "command" || !handler.command?.startsWith(codex.marker)) return false;
        const approval = state[`${codex.file}:${event}:${i}:${j}`];
        return (
          approval?.enabled !== false &&
          approval?.trusted_hash === fingerprint(event, handler, matcher)
        );
      }),
    );
  });
}

/** Tells how GroveMemory stands in Codex, and gives back whether its hooks can run. */
export async function checkCodex(hooksReady: boolean) {
  const status = await ruleStatus().catch(() => "unreadable");
  console.log(
    "Codex session rule: " +
      (status === "conflict" ? "not installed, existing file differs" : status) +
      " (" +
      file +
      ").",
  );
  if (!hooksReady) return false;
  const approved = await trusted().catch(() => undefined);
  if (approved) console.log("Codex trusts the GroveMemory hooks.");
  else {
    console.log(
      approved === false
        ? "Codex has not trusted or enabled all GroveMemory hooks."
        : "Cannot check GroveMemory hook trust. Check Codex config.toml.",
    );
    console.log("Open /hooks in Codex to review, enable and trust the GroveMemory hooks.");
  }
  return !!approved;
}

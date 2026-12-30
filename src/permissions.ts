import type { DecisionEntry } from "./answers.ts";
import type { Item } from "./items.ts";
import { linesOf } from "./threads.ts";

export const promptWarning =
  "A remembered permission does not answer a permission prompt of Claude Code, Codex or GitHub Copilot CLI.";
export const permissionLimit = "This permission covers nothing else.";

export type Audience = ReadonlyMap<string, string>;

export function audience(items: readonly Item[], session?: string): Audience {
  return session ? linesOf(items)(session, "9999-12-31T23:59:59.999Z") : new Map();
}

/** A notice describes the action only as something to ask about. Omit the original words and evidence. */
export function forSession(entry: DecisionEntry, line: Audience): DecisionEntry | undefined {
  const grant = entry.permission;
  if (!grant || entry.saidAt <= (line.get(grant.session) ?? "")) return entry;
  if (entry.lasts === "once") return undefined;
  if (!grant.sensitive) return grant.all ? entry : undefined;
  const { id, type, saidAt, lastConfirmed, appliesTo, lasts, state, sentence } = entry;
  return {
    id,
    type,
    saidAt,
    lastConfirmed,
    appliesTo,
    lasts,
    state,
    sentence: `ASK FIRST. The person allowed this elsewhere. Ask before acting here, even if the decision names everyone: ${JSON.stringify(sentence)}`,
    words: "",
    before: [],
    does: [],
    inPlace: false,
    askFirst: true,
    elsewhere: true,
  };
}

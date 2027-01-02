import { shellAgents } from "./agents.ts";
import { z } from "zod";

const moment = z
  .string()
  .min(1)
  .describe("Local YYYY-MM-DD, local YYYY-MM-DDTHH:mm or ISO timestamp with offset");
export const harnesses = [
  ...shellAgents.map((agent) => agent.harness),
  "opencode",
  "pi-roam",
].sort();
const filters = {
  session: z
    .string()
    .optional()
    .describe("Part of a title in any case or the start of a session id"),
  project: z.string().optional(),
  harness: z.enum(harnesses).optional(),
  from: moment.optional().describe("Inclusive start, local or with offset"),
  to: moment.optional().describe("Exclusive end, local or with offset"),
};
const search = {
  ...filters,
  kind: z.enum(["typed", "said", "run"]).optional(),
};
export const pastInputs = {
  past_find: z.strictObject({ ...search, query: z.string().trim().min(1) }),
  past_grep: z.strictObject({
    ...search,
    pattern: z.string(),
    flags: z
      .string()
      .regex(/^[imsu]*$/)
      .optional()
      .describe("Defaults to i. Give an empty string for case-sensitive search."),
  }),
  past_read: z.strictObject({
    ...filters,
    entry: z
      .int()
      .positive()
      .optional()
      .describe("An entry's number. With before 0 and after 0, that entry alone and in full"),
    at: moment.optional(),
    before: z.int().min(0).max(100).optional().describe("Entries before the anchor (default 5)"),
    after: z.int().min(0).max(100).optional().describe("Entries after the anchor (default 12)"),
    start: z.int().nonnegative().optional().describe("Character offset within entry"),
  }),
  past_typed: z.strictObject(filters),
};
export type PastArgs = z.infer<typeof pastInputs.past_read> &
  Partial<z.infer<typeof pastInputs.past_find> & z.infer<typeof pastInputs.past_grep>>;
export type PastName = keyof typeof pastInputs;
export const isPast = (name: string): name is PastName => Object.hasOwn(pastInputs, name);
export const pastHelp = {
  past_find: [
    "Start here. One list takes turns by rank across what the person typed, what agents said and what they ran. Naming a session by title brings its newest typed messages first, within 6,000 characters. Repeated passages with the same marks share a result per kind. Each match includes the opening message, the session agent's last reply and the next typed message when available, each numbered once for past_read. Narrow matches by kind, session, project or harness. From and to also limit the exchange.",
    { query: "words" },
  ],
  past_grep: [
    "Exact search: every entry whose text matches a regular expression (case ignored), oldest first, the newest 25. For a name, a command, a file, a flag, a number, a phrase. Same narrowing as past_find.",
    { pattern: "expression" },
  ],
  past_read: [
    "Reads a session in order: what was typed, said and run, with how long each call took. Give entry (a number from another tool) to read around it, or session and at to read from a moment, or only at to see what was running and what the most recent sessions were doing at that moment (for 'what was running when', 'what was it waiting on or stuck on').",
    { entry: 1 },
  ],
  past_typed: [
    "The newest 60 messages the person typed in a session (or in all), in order, for a stretch of time. Use it for 'what did they tell that session', 'today', 'tonight', 'is that still the latest word'.",
    {},
  ],
} as const satisfies Record<PastName, readonly [string, object]>;

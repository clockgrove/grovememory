import { z } from "zod";

const moment = z.string().min(1).describe("Local YYYY-MM-DD or ISO timestamp with offset");
const page = {
  session: z.string().optional(),
  project: z.string().optional(),
  harness: z.enum(["claude-code", "codex", "copilot"]).optional(),
  from: moment.optional().describe("Inclusive start"),
  to: moment.optional().describe("Exclusive end"),
  limit: z.int().min(1).max(100).optional(),
  offset: z.int().nonnegative().optional(),
};
export const pastInputs = {
  past_find: z.strictObject({ ...page, query: z.string().trim().min(1) }),
  past_grep: z.strictObject({
    ...page,
    pattern: z.string(),
    flags: z
      .string()
      .regex(/^[imsu]*$/)
      .optional(),
  }),
  past_read: z.strictObject({
    ...page,
    entry: z.int().positive().optional(),
    at: moment.optional(),
    start: z.int().nonnegative().optional().describe("Character offset within entry"),
  }),
  past_typed: z.strictObject(page),
};
export type PastArgs = z.infer<typeof pastInputs.past_read> &
  Partial<z.infer<typeof pastInputs.past_find> & z.infer<typeof pastInputs.past_grep>>;
export type PastName = keyof typeof pastInputs;
export const isPast = (name: string): name is PastName => Object.hasOwn(pastInputs, name);
export const pastHelp = {
  past_find: [
    "Start here to find words in past sessions. Separate lists for typed messages, agent statements and calls.",
    { query: "words" },
  ],
  past_grep: [
    "Match a JavaScript regular expression in past entries, oldest first.",
    { pattern: "expression" },
  ],
  past_read: [
    "Read around an entry, or give at and session to read forward. A moment alone shows what was running or stuck then.",
    { entry: 1 },
  ],
  past_typed: ["Read what the person typed in order, across sessions or in one.", {}],
} as const satisfies Record<PastName, readonly [string, object]>;

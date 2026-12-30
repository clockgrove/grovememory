import { z } from "zod";
import type { Answers } from "../../src/items.ts";
import type { Models } from "../../src/models.ts";
import type { LocalSearch } from "../../src/search.ts";
import { standings } from "../../src/view.ts";

type Written = Partial<{
  rule: { kind: string; target: string | null };
  follows: { rule: string; change: string };
  questions: { rule: string; to: string }[];
  costly: string;
  permission: { all: string; sensitive: string };
  sentence: string;
  lasts: string;
  until: string;
  untilAt: string;
  holdsBack: boolean;
  words: string;
  accepted: string;
  applies: string[];
  missing: string;
  /** Which earlier decision, by its sentence, and what this one does to it. */
  does: [how: string, to: string][];
}>;
type Answer = Answers[number]["answer"];
type Shown = [became: string, by?: string, sentence?: string];

export interface Script {
  /** What is written from a message, by what was typed. One that is not here holds nothing. */
  writes: Record<string, Written[]>;
  /** What a day's thread shows of a decision, by its sentence, and in which entry's words. */
  shows?: Record<string, Shown>;
  /** Decisions, by their sentence, that what happened on GitHub is said to end, by its titles. */
  github?: Record<string, string | string[]>;
  /** What each model answers to every claim, or by turns. It is "yes" for one that is not here. */
  answers?: Record<string, Answer | Answer[]>;
  /** Sentences that are only a step in the work, and repeats that say more than what they repeat. */
  cost?: Answer;
  permissionCheck?: Record<"attributed" | "granted" | "all" | "sensitive", Answer>;
  steps?: string[];
  fuller?: string[];
}

type Asked = {
  model: string;
  what: "find" | "write" | "stays" | "fuller" | "same" | "check" | "watch" | "github";
  // biome-ignore lint/suspicious/noExplicitAny: what a model was asked, as the prompt has it.
  input: any;
};

/** Models that answer as the script says, with all that they were asked. */
export function scripted({ writes, shows = {}, github = {}, answers = {}, ...more }: Script) {
  const { steps = [], fuller = [] } = more;
  const asked: Asked[] = [];
  const answer = (model: string, prompt: string): unknown => {
    if (prompt.startsWith("<")) return { found: [] }; // it looks for names
    const input = JSON.parse(prompt);
    const did = (what: Asked["what"]) => asked.push({ model, what, input });
    const [first] = input.claims ?? [];
    if (first && "question" in first && more.permissionCheck) {
      const results = more.permissionCheck;
      did("check");
      return {
        answers: input.claims.map(
          ({ claim, question }: { claim: number; question: keyof typeof results }) => ({
            claim,
            why: "So.",
            answer: results[question],
          }),
        ),
      };
    }
    if (first && "stakes" in first)
      return {
        answers: input.claims.map(({ claim }: { claim: number }) => ({
          claim,
          why: "So.",
          answer: more.cost ?? "unclear",
        })),
      };
    if (
      first &&
      !("claimed" in first) &&
      !("ends" in first) &&
      ("words" in first || "new" in first)
    ) {
      did("words" in first ? "stays" : "fuller");
      return {
        answers: input.claims.map(
          (one: { claim: number; decision?: string; new?: string; stakes?: string }) => ({
            ...{ claim: one.claim, why: "So." },
            answer:
              one.stakes !== undefined
                ? (more.cost ?? "unclear")
                : (one.decision ? !steps.includes(one.decision) : fuller.includes(one.new ?? ""))
                  ? "yes"
                  : "no",
          }),
        ),
      };
    }
    if (first && "second" in first) {
      did("same");
      const claims: { claim: number }[] = input.claims;
      return { answers: claims.map(({ claim }) => ({ claim, why: "So.", answer: "yes" })) };
    }
    if (input.claims) {
      did("check");
      const says = answers[model] ?? "yes";
      const turn = asked.filter((one) => one.model === model && one.what === "check").length - 1;
      const mixed = first?.claimed === "follows" || first?.claimed === "questions";
      return {
        answers: input.claims.map(
          ({ claim, decision, stakes }: { claim: number; decision?: string; stakes?: string }) => {
            let answer = typeof says === "string" ? says : says[turn];
            if (mixed && stakes !== undefined) answer = more.cost ?? "unclear";
            if (mixed && decision !== undefined) answer = steps.includes(decision) ? "no" : "yes";
            return { claim, why: "So.", answer };
          },
        ),
      };
    }
    if (input.events) {
      did("github");
      const events: { event: number; title: string }[] = input.events;
      return {
        over: input.decisions.flatMap(({ decision, says }: { decision: number; says: string }) =>
          events
            .filter(({ title }) => [github[says]].flat().includes(title))
            .map(({ event }) => ({ decision, event, why: "So." })),
        ),
      };
    }
    if (input.decisions) {
      did("watch");
      const entries: { entry: number; person?: string; session?: string }[] = input.thread;
      return {
        shows: input.decisions.map(({ decision, says }: { decision: number; says: string }) => {
          const [became = "unclear", by, sentence = null] = shows[says] ?? [];
          const entry = entries.find((one) => by && (one.person ?? one.session) === by)?.entry;
          return { decision, became, entry: entry ?? null, sentence };
        }),
      };
    }
    if (typeof input.message === "string") {
      did("find");
      return { holds: input.message in writes, about: input.message };
    }
    did("write");
    const known: string[] = input.earlier.map((one: { decision: string }) => one.decision);
    const typed: { message?: number; person: string }[] = input.thread;
    return {
      decisions: typed
        .filter(({ message }) => message)
        .flatMap(({ message, person }) =>
          (writes[person] ?? []).map(({ does = [], rule, follows, questions = [], ...one }) => {
            const sentence = one.sentence ?? person;
            const to = does.map(([how, to]) => ({ how, to: known.indexOf(to) + 1 }));
            const number = (text: string) => known.lastIndexOf(text) + 1;
            const links = {
              rule: rule ? { kind: rule.kind, target: rule.target && number(rule.target) } : null,
              follows: follows
                ? { rule: number(follows.rule), change: number(follows.change) }
                : null,
              questions: questions.map(({ rule, to }) => ({ rule: number(rule), to: number(to) })),
            };
            known.push(sentence);
            return {
              ...{
                message,
                lasts: "standing",
                until: null,
                untilAt: null,
                holdsBack: false,
                permission: null,
                words: person,
              },
              ...{ costly: "unclear", accepted: null, applies: [], missing: null, ...one },
              ...{ sentence, does: to },
              ...links,
              // What was open is found in what was said earlier that day.
              ...(input.day && { missing: null }),
            };
          }),
        ),
    };
  };
  const models: Models = {
    answer: async (model, { prompt, schema }) => {
      assertAccepted(schema);
      return schema.parse(answer(model, prompt));
    },
    choose: async () => assert("choose"),
    chooseEach: async () => assert("chooseEach"),
  };
  return { models, asked };
}

/** OpenAI refuses a shape in which a field may be left out, also one with a default. */
export function assertAccepted(schema: z.ZodType): void {
  const look = (at: unknown): void => {
    if (typeof at !== "object" || at === null) return;
    const { properties, required = [] } = at as { properties?: object; required?: string[] };
    for (const name of Object.keys(properties ?? {}))
      if (!required.includes(name)) throw new Error(`OpenAI needs "${name}" to be required.`);
    Object.values(at).forEach(look);
  };
  look(z.toJSONSchema(schema, { io: "input" }));
}
const assert = (what: string): never => {
  throw new Error(`Nobody should ask for ${what}.`);
};

/** Finds every item that may be found, newest first. */
export const search: LocalSearch = {
  search: async (items, _, { limit = 20, keep = () => true } = {}) =>
    [
      ...items.flatMap((item) => (item.kind === "message" ? [{ item, standings: [] }] : [])),
      ...[...standings(items).values()].map((one) => ({ item: one.decision, standings: [one] })),
    ]
      .filter(({ item }) => keep(item.id))
      .slice(-limit),
  erase: async () => true,
  close: async () => {},
};

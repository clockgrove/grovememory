/**
 * How doubt is settled, once and in one way. What takes a decision off the list, or keeps it from it,
 * is checked by a model of another family than the one that said so. Where the two differ a stronger
 * one decides, and what that cannot tell stays in doubt.
 */
import { z } from "zod";
import type { Answers, Judge } from "./items.ts";
import type { Models } from "./models.ts";

/** Who checks, and who decides where the checker and the first reader differ. */
export const CHECKERS = {
  checker: "anthropic/claude-haiku-5.5",
  third: "anthropic/claude-sonnet-5.6",
};
export type Checkers = typeof CHECKERS;

type Answer = Answers[number]["answer"];

/** Whether an answer says what the first reader said. That an event leaves something to do says so too. */
const isSame = (answer: Answer) => answer === "yes" || answer === "due";

/** What the answers to one question come to. The first reader's is not among them: it was yes. */
export function agreed([check, third]: Answers): Answer {
  if (!check) return "yes";
  return isSame(check.answer) ? check.answer : (third?.answer ?? "unclear");
}

const PLAIN = ["yes", "no", "unclear"] as const satisfies Answer[];
/** The choices where an event is said to have happened. */
export const OF_AN_EVENT = ["yes", "due", "no", "unclear"] as const satisfies Answer[];

const checked = (choices: readonly Answer[]) =>
  z.strictObject({
    answers: z.array(
      z.strictObject({
        claim: z.int(),
        why: z.string().describe("One short sentence."),
        answer: z.enum(choices),
      }),
    ),
  });

/** The model as an item names it, with the wording it was asked in. */
export const judgeOf = (model: string, wording: string): Judge => {
  const [family = model, name = model] = model.split("/");
  return { name, family, version: `${model} ${wording}` };
};

/** What a model answers to each of the claims it is shown. */
export async function askEach(
  models: Models,
  model: string,
  instructions: string,
  claims: readonly object[],
  context: object = {},
  choices: readonly Answer[] = PLAIN,
): Promise<Answer[]> {
  if (!claims.length) return [];
  const shown = claims.map((one, n) => ({ claim: n + 1, ...one }));
  const { answers } = await models.answer(model, {
    instructions,
    prompt: JSON.stringify({ claims: shown, ...context }, null, 1),
    schema: checked(choices),
  });
  return shown.map(({ claim }) => answers.find((one) => one.claim === claim)?.answer ?? "unclear");
}

/** Has each claim checked, with what is `shown` of it, and puts the answers in its `checked`. */
export async function settle(
  models: Models,
  { checker, third }: Checkers,
  {
    instructions,
    wording,
    choices,
    ...context
  }: {
    instructions: string;
    wording: string;
    choices?: readonly Answer[];
    [more: string]: unknown;
  },
  claims: { claim: { checked: Answers }; shown: object }[],
  // Claims already put to this checker in a different batch join the same third reading.
  checked: typeof claims = [],
): Promise<void> {
  const ask = async (model: string, some: typeof claims) => {
    const shown = some.map((one) => one.shown);
    const answers = await askEach(models, model, instructions, shown, context, choices);
    for (const [n, { claim }] of some.entries()) {
      const answer = answers[n] ?? "unclear";
      claim.checked = [...claim.checked, { judge: judgeOf(model, wording), answer }];
    }
  };
  await ask(checker, claims);
  await ask(
    third,
    [...checked, ...claims].filter(({ claim }) => !isSame(agreed(claim.checked))),
  );
}

/** Invented items, to build a record from. */
import type {
  Access,
  Answers,
  Correction,
  Decision,
  Evidence,
  Item,
  Message,
} from "../../src/items.ts";

export const day = (n: number) => `2031-04-${String(n).padStart(2, "0")}T09:00:00.000Z`;
/** Everything a model writes is made, and received, long after what was said. */
export const late = {
  saidAt: "2031-06-01T00:00:00.000Z",
  receivedAt: "2031-06-01T00:00:00.000Z",
  text: "",
};

type Does = Decision["does"][number]["how"];
/** What a decision does `to` an earlier one, with what the checker and the third reader answer. */
export const does = (how: Does, to: string, ...answers: Answers[number]["answer"][]) => ({
  does: [
    {
      ...{ to, how },
      checked: answers.map((answer, n) => ({
        judge: { name: `judge${n}`, family: `family${n}`, version: "1" },
        answer,
      })),
    },
  ],
});

/** What was typed on a day, and the decision read from it. */
export const said = (
  id: string,
  n: number,
  { text = id, message, ...more }: Partial<Decision> & { message?: never } = {},
  from: Partial<Message> = {},
): Item[] => [
  { ...late, id: `m-${id}`, kind: "message", saidAt: day(n), session: "a", text, ...from },
  {
    ...{ ...late, id, kind: "decision", saidAt: day(n), message: `m-${id}`, text, words: text },
    ...{ lasts: "standing", holdsBack: false, applies: "unknown", does: [], ...more },
  },
];

/** The reading of a message that gave these decisions, or the first of two readings of it. */
export const readingOf = (message: string, sentences: string[] = [], first?: true): Item[] => {
  const id = first ? `${message}-first` : `${message}-r`;
  const same = { words: "x", lasts: "standing", holdsBack: false, applies: "everywhere" } as const;
  const decisions = sentences.map((sentence) => ({ sentence, ...same, does: [] }));
  return [
    {
      ...{ ...late, id, kind: "reading", message, decisions, by: "a", ...(first && { first }) },
    },
    ...decisions.map(
      ({ sentence: text, ...rest }, n): Item => ({
        ...{ ...late, id: `${first ? id : message}-d${n + 1}`, kind: "decision", message },
        ...{ ...rest, text, saidAt: day(1) },
      }),
    ),
  ];
};

type Shows = Evidence["shows"][number];
/** What the thread up to the message of `until` shows of a decision. */
export const shown = (
  decision: string,
  until: string,
  became: Shows["became"],
  ...answers: Answers[number]["answer"][]
): Item => ({
  ...{ ...late, id: `m-${until}-e-${decision}`, kind: "evidence", session: "a" },
  ...{ until: `m-${until}`, by: "reader" },
  shows: [
    {
      ...{ decision, became, shownBy: { message: `m-${until}`, whose: "session" } },
      checked: does("ends", decision, ...answers).does.flatMap(({ checked }) => checked),
    },
  ],
});

/** What GitHub says of who can push to a repository. */
export const access = (repository: string, push = true, more: Partial<Access> = {}): Item => ({
  ...{ ...late, id: `access-${repository}`, kind: "access", repository, push, ...more },
});

export const retract = (item: string): Item => ({
  ...{ ...late, id: `r-${item}`, kind: "retraction", item },
});

/** What the person taps on a decision, on a day. */
export const tap = (
  of: string,
  says: Correction["says"],
  n: number,
  more: Partial<Correction> = {},
): Correction => ({
  ...{ ...late, id: `t-${of}-${n}`, kind: "correction", saidAt: day(n) },
  ...{ of, says, from: "page", sampled: false, ...more },
});

import { type Audience, permissionLimit } from "./permissions.ts";
/**
 * Decisions as AI Decision Records, AIDR 0.1: https://github.com/snapsynapse/aidr.
 *
 * Generated from the items and never read back. What the format asks for and nobody said is
 * "not stated".
 */
import { byReceiptThenId } from "./order.ts";
import { stringify } from "yaml";
import { about, localTime, marked, SHOWS, dueText, showing, stateText } from "./answer-text.ts";
import { absent, type DecisionEntry, type Quote, view } from "./answers.ts";
import type { Item } from "./items.ts";

export interface Aidr {
  file: string;
  markdown: string;
}

export interface Passage {
  kind: "prose" | "quote";
  text: string;
}

type Edit = (passage: Passage) => string;

const NOT_STATED = "not stated";
/** The record has one person and does not keep their name: whoever exports can give it. */
const PERSON = "the person";

/** On one line, as the format's fields need. The exact words are quoted beside it when they differ. */
const oneLine = (text = "") => text.replace(/\s+/g, " ").trim() || NOT_STATED;
const fields = (all: Record<string, string>) =>
  Object.entries(all)
    .map(([name, value]) => `- ${name}: ${value}`)
    .join("\n");
const day = (time: string) => time.slice(0, 10);

/** Writes the document of any decision that counts, and says which others it links to. */
function writer(items: readonly Item[], name?: string, timeZone?: string, line?: Audience) {
  const arbiter = name?.trim() ? oneLine(name) : PERSON;
  const { all, entries } = view(items, undefined, undefined, undefined, line);
  const restricted = new Set(
    line
      ? items.flatMap((item) => (item.kind === "decision" && item.permission ? [item.message] : []))
      : [],
  );
  const scheduled = (id: string) => all.get(id)?.decision.untilAt;

  // Numbered in the order received, with those that do not count, so later items change no number.
  const received = items
    .filter(({ kind }) => kind === "decision" || kind === "addition")
    .sort(byReceiptThenId);
  const numbers = new Map(
    received.map(({ id }, n) => [id, `AIDR-${String(n + 1).padStart(4, "0")}`]),
  );
  const fileOf = (id: string) => `${numbers.get(id)}-${id}.md`;

  // The format has room for one record each way: the one that ended it, and the last it ended.
  const supersededBy = new Map<string, string>();
  const supersedes = new Map<string, string>();
  for (const { id, state, by } of entries.values())
    if (by && (state === "replaced" || state === "ended")) {
      supersededBy.set(id, by.id);
      supersedes.set(by.id, id);
    }

  const write = (entry: DecisionEntry, edit: Edit = ({ text }) => text, omissions = false) => {
    const prose = (text: string) => oneLine(edit({ kind: "prose", text }));
    const quote = (text: string) => edit({ kind: "quote", text });
    const { id, words, sentence, saidAt, state, accepted, by } = entry;
    const source = all.get(id)?.message;
    const message = source && !restricted.has(source.id) ? source : undefined;
    const limit = scheduled(id);
    const linked = new Set<string>();
    const title = prose(sentence);
    const evidence = (other: Quote, says: (link: string) => string) => {
      linked.add(other.id);
      const link = `[${numbers.get(other.id)}](${fileOf(other.id)})`;
      const quoted = marked(quote(other.sentence)).replace(/^/gm, "  ");
      return `- ${says(link)}. Said ${other.saidAt}, ${about(other)}:\n\n${quoted}`;
    };

    const [newer, older] = [supersededBy.get(id), supersedes.get(id)];
    const open = !newer && (state === "leaning" || state === "unsure");
    const status = newer ? "superseded" : open ? "open" : "arbitrated";
    const kept = quote(words);
    const quotedWords = `The person's ${kept === words ? "exact " : ""}words:\n\n${marked(kept)}`;
    const whole =
      message && oneLine(message.text) !== oneLine(words) ? quote(message.text) : undefined;
    const context = [
      ...(message && whole !== undefined
        ? [
            `${message.pointer !== undefined ? "Only the opening of the person's message" : whole === message.text ? "The person's whole message" : "The person's message"}:\n\n${marked(whole)}`,
          ]
        : []),
      ...(message?.answering !== undefined && message.answering !== accepted
        ? [
            `What the message was answering, as far as the record keeps it:\n\n${marked(quote(message.answering))}`,
          ]
        : []),
      // An open record has no Arbitration to hold them.
      ...(open ? [quotedWords] : []),
    ];
    const proposal = accepted === undefined ? undefined : quote(accepted);
    const [agent, position] =
      accepted === undefined
        ? [
            arbiter,
            {
              ...{ model: "human", provider: "human" },
              ...{ stance: open ? "abstain" : "recommend", summary: title },
            },
          ]
        : [
            oneLine(message?.agent),
            {
              ...{ model: oneLine(message?.model), provider: NOT_STATED },
              // The record does not say whether the agent recommended it, asked, or offered a choice.
              ...{ stance: "abstain", summary: oneLine(proposal) },
            },
          ];

    const front = {
      ...{ id: numbers.get(id), title, status, date: day(saidAt) },
      ...(!open && { decided: day(saidAt) }),
      arbiter,
      ...(older && { supersedes: numbers.get(older) }),
      ...(newer && { superseded_by: numbers.get(newer) }),
    };
    const markdown = [
      `---\n${stringify(front, { lineWidth: 0 })}---`,
      `# ${numbers.get(id)}: ${title}`,
      "Generated from the memory's record. Edits to this file are never read back.",
      [
        `- How it stands: ${[stateText(entry), ...dueText(entry)].join(", ")}.`,
        ...(limit
          ? [
              `- Said: ${localTime(saidAt, timeZone)}.`,
              `- ${entry.untilAt ? "Lasts: until" : "Previous limit:"} ${localTime(limit, timeZone)}.`,
            ]
          : [
              `- Lasts: ${entry.until === undefined ? entry.lasts : `until ${prose(entry.until)}`}.`,
            ]),
        `- Scope: ${about(entry)}.`,
        ...(entry.missing === undefined ? [] : [`- Not known: ${prose(entry.missing)}.`]),
        entry.verbatim
          ? "- Title and decision: written by the person. The original words are below."
          : omissions
            ? "- Title and decision: one sentence in a model's words. Quotations mark omissions with […]."
            : "- Title and decision: one sentence in a model's words. The exact words are below, and count where the two differ.",
      ].join("\n"),
      "## Context",
      ...(context.length ? context : ["Not stated."]),
      "## Question",
      "Not stated.",
      "## Positions",
      `### Position: ${agent}`,
      fields({ agent, ...position }),
      ...(accepted === undefined
        ? ["No proposal is on record as answered."]
        : [
            `What the person agreed to, in session ${oneLine(message?.session)}. The record does not say whether the agent recommended it, asked, or offered a choice, so the stance is \`abstain\`.`,
            // The field above has it on one line.
            ...(proposal === undefined || oneLine(accepted) === accepted
              ? []
              : [`Its ${proposal === accepted ? "exact " : ""}words:\n\n${marked(proposal)}`]),
          ]),
      ...(open
        ? []
        : [
            "## Arbitration",
            fields({ decided_by: arbiter, date: day(saidAt), decision: title }),
            quotedWords,
          ]),
      "## Evidence",
      `- Decision \`${id}\`, from message \`${message?.id}\` of ${message?.saidAt}, session ${oneLine(message?.session)}: where the person said it.`,
      ...(by
        ? [
            evidence(by, (link) =>
              state === "unsure"
                ? `Not settled: whether ${link} changed this one`
                : `${link} ${{ replaced: "replaces", again: "was said before, and has the date of" }[state as string] ?? "ends"} this one`,
            ),
          ]
        : []),
      ...(entry.endedBy
        ? [evidence(entry.endedBy, (link) => `${link} ended the earlier decision`)]
        : []),
      ...entry.before.map((old) => evidence(old, (link) => `This one took the place of ${link}`)),
      ...showing(entry).map(
        ({ became, whose, saidAt, words }) =>
          `- ${became}, as ${SHOWS[whose]} by ${saidAt}:\n\n${marked(quote(words)).replace(/^/gm, "  ")}`,
      ),
    ].join("\n\n");
    return { file: fileOf(id), markdown: `${markdown}\n`, linked: [...linked] };
  };
  return { entries, write, scheduled };
}

/**
 * One decision. Throws when no decision that counts has that id. `arbiter` is the person's name, for
 * the document alone.
 */
export function aidrOf(
  items: readonly Item[],
  id: string,
  arbiter?: string,
  timeZone?: string,
  line?: Audience,
): Aidr {
  const { entries, write } = writer(items, arbiter, timeZone, line);
  const entry = entries.get(id);
  if (!entry) throw absent(items, id);
  const { file, markdown } = write(entry);
  return { file, markdown: entry.permission ? markdown + "\n" + permissionLimit : markdown };
}

/** Every standing or timed decision, whether or not it still holds, and every one that those link to. */
export function* drafts(items: readonly Item[], arbiter?: string, timeZone?: string) {
  const { entries, write, scheduled } = writer(items, arbiter, timeZone);
  const lasting = [...entries.values()].filter(
    ({ lasts, id }) => lasts === "standing" || scheduled(id),
  );
  const wanted = new Set(lasting.map(({ id }) => id));
  for (const id of wanted) {
    const entry = entries.get(id);
    if (!entry) continue;
    const passages: Passage[] = [];
    const { linked } = write(entry, (passage) => {
      passages.push(passage);
      return passage.text;
    });
    yield {
      passages,
      render(edits: string[]): Aidr {
        const omissions = passages.some(
          ({ kind, text }, i) => kind === "quote" && text !== edits[i],
        );
        // Replay the same writer so that only values, never links or markup, can change.
        let index = 0;
        const { file, markdown } = write(
          entry,
          ({ kind, text }) => {
            const original = passages[index];
            const edited = edits[index++];
            if (original?.kind !== kind || original.text !== text || edited === undefined)
              throw new Error("Export text changed during review.");
            return edited;
          },
          omissions,
        );
        return { file, markdown: entry.permission ? markdown + "\n" + permissionLimit : markdown };
      },
    };
    for (const other of linked) wanted.add(other);
  }
}

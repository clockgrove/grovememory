import { permissionLimit, promptWarning } from "./permissions.ts";
/** The entries of `src/answers.ts` as the text that an agent reads. */
import type { DecisionEntry, Entry, Quote } from "./answers.ts";
import { decisionIds } from "./answers.ts";
import { markLines } from "./lines.ts";
import { shortIds } from "./ids.ts";
import type { Answers, Item } from "./items.ts";

/** Text from the record, each line marked, so none of it reads as the tool's own. */
export const marked = (text: string) => markLines(">", text);
const block = (label: string, text: string) => `${label}\n${marked(text)}`;
const under = (text: string) => text.replace(/^/gm, "  ");
/** The same on one line, which begins with the mark. */
export function line(text: string, limit = Infinity) {
  const words = text.replace(/[\s\u0085]+/g, " ").trim();
  return words.length <= limit
    ? `> ${words}`
    : `> ${words.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

export const about = ({ appliesTo }: Pick<Quote, "appliesTo">) => {
  if (appliesTo === "unknown") return "not known what it applies to";
  return `applies ${Array.isArray(appliesTo) ? `to ${appliesTo.join(", ")}` : appliesTo}`;
};

/** How a decision stands, in words. */
export const STATE: Record<DecisionEntry["state"], string> = {
  holds: "HOLDS",
  leaning: "A LEANING, not decided: it binds nobody",
  once: "FOR THAT ONE TIME, not to be done again",
  again: "SAID AGAIN: go by the earlier decision, which has this day",
  replaced: "NO LONGER HOLDS: the person replaced it",
  ended: "NO LONGER HOLDS: the person ended it",
  happened: "NO LONGER HOLDS: what it waited for has happened",
  stale:
    "STALE: nothing has told for some days whether what it waits for has happened. Ask the person before you rely on it",
  unsure: "UNSURE whether it still holds. Ask the person before you go by it or against it",
  withdrawn: "WITHDRAWN, recorded by mistake",
};

export const stateText = (entry: DecisionEntry) =>
  entry.state === "again" && entry.endedBy !== undefined
    ? "SAID AGAIN, NO LONGER HOLDS"
    : STATE[entry.state];

/** What each change to what holds means, for `what_changed`. */
export const CHANGES = {
  starts: "new in what holds",
  reworded: "the wording changed",
  "holds again": "it was not in what holds, and is again",
  ends: "no longer in what holds",
  "now due": "still listed, and the time has come for what it says to do",
  "no longer due": "still listed, and it waits for its event again",
  "now ask first": "still listed, but it is not sure any more that it holds",
  "no longer ask first": "it is sure again that it holds",
};

/** How an answer is written. `short` gives the id a tool takes in place of the whole one. */
export interface Writing {
  short: (id: string) => string;
  /** With what it was read from, what it did and who checked that. */
  full?: boolean;
  timeZone?: string | undefined;
}
export function localTime(at: string, timeZone?: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(at));
}
const PLAIN: Writing = { short: (id) => id };

/** A decision in one line under another. */
const beside = (label: string, { id, saidAt, sentence }: Quote, { short }: Writing) =>
  under(`${label} [${short(id)}] ${saidAt.slice(0, 10)} ${line(sentence)}`);

const answered = (checked: Answers) =>
  checked.length
    ? `, checked by ${checked.map(({ judge, answer }) => `${judge.name} (${judge.family}): ${answer}`).join(", ")}`
    : "";

const MARK =
  "ASK FIRST: it may hold you back and it is not sure that it still holds, so keep to it until the person says";

/** That its time has come, with whose word that is. */
export const dueText = ({ due }: DecisionEntry) =>
  due ? [`DUE since ${due.saidAt.slice(0, 10)}, as ${SHOWS[due.whose]}`] : [];

/** The list of what holds as text: a line for each decision, under a heading for what it is about. */
export function listText(
  entries: readonly DecisionEntry[],
  { short, timeZone }: Writing = PLAIN,
): string {
  const where = ({ appliesTo }: DecisionEntry) =>
    Array.isArray(appliesTo)
      ? `For ${appliesTo.join(", ")}`
      : appliesTo === "everywhere"
        ? "Everywhere"
        : "Not known what for";
  return [...Map.groupBy(entries, where)]
    .map(([place, group]) => {
      const lines = group.map((entry) => {
        const { id, sentence, until, missing, lastConfirmed, askFirst, inPlace, due } = entry;
        const marks = [
          askFirst && !entry.elsewhere && MARK,
          inPlace && "IN PLACE",
          ...dueText(entry),
        ].filter(Boolean);
        const lasts = entry.untilAt
          ? ` (until ${localTime(entry.untilAt, timeZone)})`
          : due || until === undefined
            ? ""
            : ` (until: ${until})`;
        // What a session wrote can be long, and statement_history has it.
        const by = due?.whose === "github" ? ` (${due.words})` : "";
        const reason = askFirst && entry.by ? ` (what changed: ${entry.by.sentence})` : "";
        const open = missing === undefined ? "" : ` (not known: ${missing})`;
        const limit = entry.permission
          ? " " + permissionLimit + " " + promptWarning + "\n" + marked(entry.words)
          : "";
        return `[${short(id)}] ${[lastConfirmed.slice(0, 10), ...marks].join(", ")} ${line(sentence + lasts + by + reason + open)}${limit}`;
      });
      return `${place}:\n${lines.join("\n")}`;
    })
    .join("\n\n");
}

/** Who shows how a decision stands. */
export const SHOWS = {
  person: "the person said",
  session: "the session wrote",
  github: "GitHub has it",
};

/** What shows how it stands: that its time came, and what was shown last. */
export const showing = ({ due, shown }: DecisionEntry) =>
  [due, shown?.saidAt === due?.saidAt ? undefined : shown].filter((one) => one !== undefined);

const endingText = ({ endedBy }: DecisionEntry, how: Writing) =>
  endedBy ? [beside("ended by", endedBy, how)] : [];

/** One decision as text. */
function decisionText(entry: DecisionEntry, how: Writing): string[] {
  const { state, askFirst, saidAt, lastConfirmed, sentence, words, before, by, now } = entry;
  const [said, confirmed] = [saidAt, lastConfirmed].map((time) => time.slice(0, 10));
  const heading = [
    `${entry.elsewhere && entry.state === "holds" ? "ASK FIRST" : askFirst && !entry.elsewhere ? MARK : stateText(entry)} [${how.short(entry.id)}]`,
    `said ${said}`,
    ...(confirmed !== said ? [`last confirmed ${confirmed}`] : []),
    about(entry),
    ...(entry.inPlace ? ["in place"] : []),
    ...dueText(entry),
  ];
  return [
    ...(now ? [`NOW [${how.short(now.id)}] ${now.saidAt.slice(0, 10)} ${line(now.sentence)}`] : []),
    `${heading.join(", ")}:`,
    marked(sentence),
    ...(entry.permission ? [permissionLimit] : []),
    ...(entry.elsewhere || words === sentence ? [] : [under(block("said:", words))]),
    ...(entry.untilAt
      ? [under(`until ${localTime(entry.untilAt, how.timeZone)}`)]
      : entry.until === undefined
        ? []
        : [under(`until ${line(entry.until)}`)]),
    ...(entry.missing === undefined ? [] : [under(`not known: ${line(entry.missing)}`)]),
    ...(by && by.id !== now?.id
      ? [beside(state === "unsure" ? "maybe changed by" : "by", by, how)]
      : []),
    ...endingText(entry, how),
    ...(entry.correction
      ? [
          under(
            `the person said of this entry on ${entry.correction.saidAt.slice(0, 10)}: ${entry.correction.says}`,
          ),
        ]
      : []),
    ...before.map((one) => beside("before", one, how)),
    ...(!how.full
      ? []
      : [
          ...(entry.previous ?? []).map((text) => under(block("previous wording:", text))),
          ...(entry.accepted === undefined
            ? []
            : [under(block("agreeing to, in the session's words:", entry.accepted))]),
          ...entry.does.map(({ id, how: does, checked }) =>
            under(`it ${does} [${how.short(id)}]${answered(checked)}`),
          ),
          ...showing(entry).map((shown) =>
            under(
              block(
                `${shown.became}, as ${SHOWS[shown.whose]}${shown.whose === "session" ? ", which can be wrong about its own work" : ""} by ${shown.saidAt.slice(0, 10)}${answered(shown.checked)}:`,
                shown.words,
              ),
            ),
          ),
        ]),
  ];
}

/** One entry as text. */
export function toText(entry: Entry, how: Writing = PLAIN): string {
  if (entry.type === "brief")
    return `${entry.decisions.map((id) => `[${how.short(id)}]`).join(" ")} ${entry.lastConfirmed.slice(0, 10)}${Array.isArray(entry.appliesTo) ? "" : `, ${about(entry)}`} ${line(entry.text)}`;
  if (entry.type === "aidr")
    return block(`FILE ${entry.file}, each line marked with "> ":`, entry.markdown);
  // No tool takes the id of a note or a message, so neither is given.
  if (entry.type === "note")
    return [
      block(
        `NOTE, ${entry.basis} by a session, not the person's words, saved ${entry.savedAt.slice(0, 10)}:`,
        entry.note,
      ),
      block("Saved by session:", entry.session),
      ...(["agent", "model", "project"] as const).flatMap((name) =>
        entry[name] === undefined ? [] : [block(`Its ${name}:`, entry[name])],
      ),
    ].join("\n");
  if (entry.type === "message") {
    const { saidAt, typedIn, words, wholeMessageAt, decisions, answering } = entry;
    return [
      block(`MESSAGE, said ${saidAt.slice(0, 10)}, in ${typedIn ?? "a project not known"}:`, words),
      ...(wholeMessageAt === undefined
        ? []
        : [block("Only the opening. The whole message is at:", wholeMessageAt)]),
      ...decisions.flatMap((one) => [
        beside(`read from it, ${stateText(one)}`, one, how),
        ...endingText(one, how),
      ]),
      // A reply that nothing was read from says nothing without what it answered.
      ...(!decisions.length && answering !== undefined
        ? [block("Answering, in the session's words:", answering)]
        : []),
      ...(decisions.length
        ? []
        : ["No decision was read from it: it may settle nothing, or not have been read yet."]),
    ].join("\n");
  }
  return [
    ...("change" in entry
      ? [`CHANGE to [${how.short(entry.id)}]: ${entry.change} (${CHANGES[entry.change]}).`]
      : []),
    ...("place" in entry && entry.place === "asked" ? ["THE DECISION YOU ASKED ABOUT."] : []),
    ...decisionText(entry, how),
    ...(entry.withdrawnBecause === undefined
      ? []
      : [block("Why it was withdrawn:", entry.withdrawnBecause)]),
  ].join("\n");
}

/** How entries are written for `items`: with short ids, and in full for a history. */
export const writing = (items: readonly Item[], full = false, timeZone?: string): Writing => ({
  ...{ short: shortIds(decisionIds(items)), full, timeZone },
});

/** The kinds of item the record keeps, and how each one is written as a Markdown file. */
import { parse, stringify } from "yaml";
import { z } from "zod";

/** A UTC time to the millisecond, as `Date.toISOString` writes it, so times compare as text. */
export const Time = z.iso.datetime({ precision: 3 });

/** Lower case, so two ids never share a file on a disk that ignores case. The caller picks it. */
export const itemIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/;
export const Id = z.string().regex(itemIdPattern);

/**
 * A project's name, from its repository's address, its folder or a name someone gave: the last part
 * alone, so no owner, user or path is kept. Not for a home folder, whose last part is a person.
 */
export function projectName(from: string): string {
  const last =
    from
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .at(-1) ?? "";
  return last
    .replace(/\.git$/i, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._-]+/gu, "-");
}

export const Project = z
  .string()
  .min(1)
  .refine((name) => projectName(name) === name, "It is not a project's name alone.");

/** On every item. `text` is the body of the file, kept exactly. */
const common = {
  id: Id,
  /** When it was said, or for what a model wrote, made. A decision has its message's time. */
  saidAt: Time,
  /** When the record took it in. The record sets it. */
  receivedAt: Time,
  text: z.string(),
};

/** Lower case, so one family written two ways never counts as two. */
const Label = z.string().regex(/^[a-z0-9][a-z0-9._/-]*$/);

/** A model identifier, optionally prefixed by its maker. */
export const Model = z.string().regex(/^[a-z0-9][a-z0-9._/:-]*$/);

/**
 * A model that answered. Models that share their mistakes share a `family`.
 */
export const Judge = z.strictObject({ name: Model, family: Label, version: z.string().min(1) });
export type Judge = z.infer<typeof Judge>;

/** A word that the program a session runs in has for a way of working. */
const Mode = z.string().regex(/^[a-z]+$/i);

/** `text` is what the person typed. */
const Message = z.strictObject({
  ...common,
  kind: z.literal("message"),
  /** Typed during a running feed. Gets priority until its first reading. */
  live: z.literal(true).optional(),
  session: z.string(),
  /** Where it was typed, as `projectName` gives it. */
  project: Project.optional(),
  /** The session's title at that time. It can be older than what the session works on. */
  title: z.string().optional(),
  /** The projects that the session's last commands and pull requests were in, most used first. */
  worked: z.array(Project).min(1).optional(),
  /** The repositories in `project` and `worked` that had another name before, as their host told. */
  renamed: z
    .array(z.strictObject({ was: Project, now: Project }))
    .min(1)
    .optional(),
  /** How the session asked before it acted when it was typed, as its log says: `auto`, `plan`. */
  mode: Mode.optional(),
  /** What the message was answering. */
  answering: z.string().optional(),
  /** When the session had written that. */
  answeringAt: Time.optional(),
  /** The program the session ran in, and the model that said what the message was answering. */
  agent: z.string().optional(),
  model: z.string().optional(),
  /** Where the whole message is, when `text` is shortened. */
  pointer: z.string().optional(),
});

/**
 * A session that went on under another id: moved to another account, resumed as a new one or forked.
 * What was said in the session `of` by `until` was said in this one too. After that they are two.
 */
const Copy = z.strictObject({
  ...common,
  kind: z.literal("copy"),
  session: z.string(),
  of: z.string(),
  until: Time,
});

/**
 * What one model of another family than the writer's, or the third reader, answers to one question.
 * `due` is only for an event: it has happened, and what the decision says to do then is to be done.
 */
const Answers = z.array(
  z.strictObject({ judge: Judge, answer: z.enum(["yes", "due", "no", "unclear"]) }),
);
export type Answers = z.infer<typeof Answers>;

/**
 * How long a decision lasts, which says what can end it.
 * - `standing`: how something is or is to be. Only the person's choosing otherwise ends it.
 * - `until`: it names the event that ends it.
 * - `once`: for one occasion. It is kept and never listed.
 * - `leaning`: the person thinks aloud. It binds nobody, and changes nothing, until it is taken up.
 */
export const LASTS = ["standing", "until", "once", "leaning"] as const;

/**
 * What a decision does to an earlier one that held.
 * - `again`: it says the same. The earlier one stays and gets a new date.
 * - `narrows`: the earlier one holds with an exception or something more. This one is the whole
 *   sentence with it.
 * - `replaces`: this one holds instead.
 * - `ends`: the earlier one is over and nothing holds in its place.
 */
export const HOW = ["again", "narrows", "replaces", "ends"] as const;

export const RULES = ["single", "recurring", "depends"] as const;

/** What a model wrote of one decision, beside its sentence. */
const decided = {
  permission: z.strictObject({ all: z.boolean(), sensitive: z.boolean() }).optional(),
  /** The person's exact words. */
  words: z.string().min(1),
  /** What the session had proposed and these words agree to, in its own words. */
  accepted: z.string().min(1).optional(),
  lasts: z.enum(LASTS),
  /** For `until`, and no other: the event that ends it. */
  until: z.string().min(1).optional(),
  /** When the event is just the passage of time. */
  untilAt: Time.optional(),
  /** Whether it tells sessions not to do something, or to wait or ask first. */
  holdsBack: z.boolean(),
  lowStakes: z.boolean().optional(),
  /** What it is about, which can differ from where it was typed. */
  applies: z.union([z.enum(["everywhere", "unknown"]), z.array(Project).min(1)]),
  /** What the words point at that nothing names, so that the sentence leaves it open. */
  missing: z.string().min(1).optional(),
  /** What it does to earlier ones. `checked` has what others say to one that takes something away. */
  does: z.array(z.strictObject({ to: Id, how: z.enum(HOW), checked: Answers })),
  /** What a later choice will settle, or leave in doubt. The target may not exist yet. */
  rule: z.strictObject({ kind: z.enum(RULES), target: Id.optional() }).optional(),
  /** Both sources of a consequence. One judgment covers it and everything it displaces. */
  follows: z.strictObject({ rule: Id, change: Id, checked: Answers }).optional(),
  /** Choices put in doubt by this change under an explicit dependency. */
  questions: z.array(z.strictObject({ rule: Id, to: Id, checked: Answers })).optional(),
  /** The decisions of earlier readings of its message that this one stands for. */
  was: z.array(Id).min(1).optional(),
};

/** `text` is the decision as one sentence that stands alone, written as its outcome. */
const Decision = z.strictObject({
  ...common,
  kind: z.literal("decision"),
  message: Id,
  /** The correction its message was read again for. It counts only as long as that one does. */
  after: Id.optional(),
  ...decided,
});

/**
 * All that was read from one message, kept as one item before the decisions themselves. So a message
 * counts as read once, also when it held none, and a run that stopped is finished from here. Its id
 * comes from the message's, so two runs never read one message two ways. `after` is the correction
 * that says that a decision from it is wrong, when it was read again for that. `first` marks a reading
 * before the reply or earlier history was known. While history is missing, `text` keeps the finder's
 * subject for the chronological pass. See `src/readings.ts` for which reading counts.
 */
const Reading = z.strictObject({
  ...common,
  kind: z.literal("reading"),
  message: Id,
  after: Id.optional(),
  first: z.literal(true).optional(),
  /** The readings of this message that a manual reading takes the place of. */
  replaces: z.array(Id).min(1).optional(),
  decisions: z.array(z.strictObject({ sentence: z.string().min(1), ...decided })),
  /** The models that read it, and the wording they were asked in. */
  by: z.string().min(1),
});

/**
 * What a session's thread shows of its open decisions, up to the message `until`.
 * - `happened`: the event that ends it has happened.
 * - `open`: it has not.
 * - `in place`: what was chosen is carried out.
 * - `taken up`: the session went by a leaning, and the person let that stand.
 * - `unclear`: the thread does not tell.
 *
 * `shownBy` is the entry that shows it: the person's words in a message, or what the session wrote
 * before it.
 *
 * Without a `session` it is what happened on GitHub on one day: `until` is the last `events` item that
 * was read, `event` the one that shows it, and only `happened` says anything.
 */
const Evidence = z.strictObject({
  ...common,
  kind: z.literal("evidence"),
  session: z.string().optional(),
  until: Id,
  /** The `events` items that were read. */
  days: z.array(Id).min(1).optional(),
  shows: z.array(
    z.strictObject({
      decision: Id,
      became: z.enum(["happened", "open", "in place", "taken up", "unclear"]),
      shownBy: z.strictObject({ message: Id, whose: z.enum(["person", "session"]) }).optional(),
      event: z.strictObject({ of: Id, n: z.int().min(0) }).optional(),
      checked: Answers,
    }),
  ),
  by: z.string().min(1),
});

/**
 * What was merged, closed or released in one repository on one UTC day, as GitHub told once it was
 * over. `saidAt` is the day's end. An empty list is kept too, so no day is asked about twice.
 */
const Events = z.strictObject({
  ...common,
  kind: z.literal("events"),
  project: Project,
  /** The repository on GitHub, as `owner/name`. */
  address: z.string().min(1),
  events: z.array(
    z.strictObject({
      what: z.enum(["issue", "pull request", "release"]),
      /** `#12`, or the tag of a release. */
      which: z.string().min(1),
      title: z.string(),
      /** `merged`, `not merged`, `released`, `pre-released`, `reopened`, or GitHub's reason for closing an issue. */
      became: z.string(),
      /** The branch that a pull request was merged into, and whether it is the repository's default one. */
      into: z.strictObject({ branch: z.string().min(1), isDefault: z.boolean() }).optional(),
      at: Time,
    }),
  ),
});

/** Whether the person's own login can push to a repository on GitHub, as GitHub answered at `saidAt`. */
const Access = z.strictObject({
  ...common,
  kind: z.literal("access"),
  /** What the ids of its `events` items begin with. */
  repository: Label,
  push: z.boolean(),
});

/** A session's own conclusion, never the person's words. */
const Note = z.strictObject({
  ...common,
  kind: z.literal("note"),
  session: z.string(),
  basis: z.enum(["inferred", "relayed"]),
  /** The program the session ran in, and its model. */
  agent: z.string().optional(),
  model: z.string().optional(),
  /** Where the session worked, as `projectName` gives it. */
  project: Project.optional(),
});

/** What one step of a dream did, and what it was charged. A dry run works out the next one's from it. */
const Spending = z.strictObject({
  ...common,
  kind: z.literal("spending"),
  step: Label,
  /** How many of what the step works on: messages or decisions. */
  did: z.int().min(0),
  seconds: z.number().min(0),
  models: z.array(
    z.strictObject({
      model: Model,
      calls: z.int().min(1),
      /** Sent to the model, its instructions included. */
      characters: z.int().min(0),
      usd: z.number().min(0),
    }),
  ),
});

/**
 * What the person says of a decision with one tap.
 * - `still true`: it holds now.
 * - `outdated`: it was right, and is over.
 * - `only once`: it was an order for one occasion.
 * - `wrong`: they never decided that.
 */
export const SAYS = ["still true", "outdated", "only once", "wrong"] as const;

/**
 * The person's own word on one decision, which no model checks. `src/corrections.ts` records it.
 * `saidAt` is when they tapped. `text` is empty.
 */
const Correction = z.strictObject({
  ...common,
  kind: z.literal("correction"),
  /** The decision. */
  of: Id,
  says: z.enum(SAYS),
  /** Where they tapped: on the owner's page, or in a question that a session showed them. */
  from: z.enum(["page", "dialog"]),
  /** Whether the entry was drawn at random, and not picked by anyone. Only such ones make a rate. */
  sampled: z.boolean(),
});

/**
 * Takes back a decision, an evidence or a note that should not have been written, or a correction, at
 * every time. `text` is why. A person changing their mind is a new decision, not a retraction.
 */
const Retraction = z.strictObject({
  ...common,
  kind: z.literal("retraction"),
  item: Id,
});

/** Direct page input goes through name redaction like a message. */
const Addition = z.strictObject({
  ...common,
  kind: z.literal("addition"),
  applies: z.union([z.literal("everywhere"), z.array(Project).length(1)]),
});
const Wording = z.strictObject({
  permissionAll: z.boolean().optional(),
  ...common,
  kind: z.literal("wording"),
  of: Id,
  sampled: z.boolean().optional(),
});

export const EXTRACT_LIMIT = 4000;

/** The first and last assistant rows covered, and what prompted the look. */
const SessionExtract = z.strictObject({
  ...common,
  kind: z.literal("extract"),
  session: z.string(),
  until: Time,
  decisions: z.array(Id),
  messages: z.array(Id),
  text: z.string().max(EXTRACT_LIMIT),
});

export const Item = z.discriminatedUnion("kind", [
  Message,
  SessionExtract,
  Copy,
  Reading,
  Decision,
  Evidence,
  Events,
  Access,
  Note,
  Spending,
  Correction,
  Retraction,
  Addition,
  Wording,
]);

export type Item = z.infer<typeof Item>;
export type Kind = Item["kind"];
export type ItemOf<K extends Kind> = Extract<Item, { kind: K }>;
export type Message = ItemOf<"message">;
export type Copy = ItemOf<"copy">;
export type Reading = ItemOf<"reading">;
export type Decision = ItemOf<"decision">;
export type Evidence = ItemOf<"evidence">;
export type DayOnGitHub = ItemOf<"events">;
export type Access = ItemOf<"access">;
export type Note = ItemOf<"note">;
export type Spending = ItemOf<"spending">;
export type Correction = ItemOf<"correction">;
export type Retraction = ItemOf<"retraction">;

export class NewerFormat extends Error {}

export class SkippedItem extends Error {
  override name = "SkippedItem";
  readonly id: string;
  readonly why: "newer" | "unreadable";

  static from(id: string, error: unknown) {
    return new SkippedItem(id, error instanceof NewerFormat ? "newer" : "unreadable");
  }

  constructor(id: string, why: SkippedItem["why"]) {
    super(
      why === "newer"
        ? `Item ${id} is newer. Restart or update the feeder.`
        : `Item ${id} is unreadable.`,
    );
    this.id = id;
    this.why = why;
  }
}

export const knownKind = (kind: string) =>
  Item.options.some(({ shape }) => shape.kind.value === kind);

const VERSION = 1;

/**
 * An item as Markdown: every field but `text` in the frontmatter, then `text` as it is. No line is
 * folded: folding changes a text in which a line of spaces follows an indented one.
 */
export function toMarkdown({ text, ...fields }: Item, { legacy = false } = {}): string {
  const front = stringify(legacy ? fields : { version: VERSION, ...fields }, { lineWidth: 0 });
  return `---\n${front}---\n\n${text}`;
}

export function fromMarkdown(markdown: string): Item {
  // The first closing line is ours: YAML indents every line of a value.
  const [, fields, text] = /^---\n(.*?\n)---\n\n(.*)$/s.exec(markdown) ?? [];
  if (fields === undefined) throw new Error("It has no frontmatter.");
  const { version = 1, ...data } = parse(fields, { logLevel: "error" });
  if (typeof version === "number" && version > VERSION) throw new NewerFormat();
  if (version !== VERSION) throw new Error("Invalid item version.");
  if ("text" in data || (typeof data.kind === "string" && !knownKind(data.kind)))
    throw new NewerFormat();
  const result = Item.safeParse({ ...data, text });
  // YAML scalars and the body can be slices retaining the parser's whole input buffers.
  if (result.success) return structuredClone(result.data);
  if (result.error.issues.some((issue) => issue.code === "unrecognized_keys"))
    throw new NewerFormat();
  throw result.error;
}

/** Whether a field's schema holds only what code writes: an id, a time, a judge, a fixed word. */
function isFixed(schema: z.ZodType): boolean {
  if ([Id, Time, Judge, Label, Model, Mode].some((fixed) => fixed === schema)) return true;
  if (schema instanceof z.ZodUnion) return (schema.options as z.ZodType[]).every(isFixed);
  if (schema instanceof z.ZodArray) return isFixed(schema.element as z.ZodType);
  return [z.ZodLiteral, z.ZodEnum, z.ZodNumber, z.ZodBoolean].some(
    (kind) => schema instanceof kind,
  );
}

/**
 * A copy of a value of this schema, with `change` made to every text in it. A field that is not
 * known to be fixed counts as text, so a new one is never missed.
 */
function mapText(
  schema: z.ZodType,
  value: unknown,
  change: (text: string) => string,
  project: (name: string) => string = (name) => name,
): unknown {
  if (value === undefined || isFixed(schema)) return value;
  if (schema === Project && typeof value === "string") return project(value);
  if (schema instanceof z.ZodOptional)
    return mapText(schema.unwrap() as z.ZodType, value, change, project);
  if (schema instanceof z.ZodUnion) {
    const holds = (option: z.ZodType) => option.safeParse(value).success;
    const option = (schema.options as z.ZodType[]).find(holds);
    if (!option) throw new Error("It is not an item of a known kind.");
    return mapText(option, value, change, project);
  }
  const shape: Record<string, z.ZodType> = schema instanceof z.ZodObject ? schema.shape : {};
  const element = schema instanceof z.ZodArray ? (schema.element as z.ZodType) : z.unknown();
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((one) => mapText(element, one, change, project));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [
      name,
      mapText(shape[name] ?? z.unknown(), one, change, project),
    ]),
  );
}

/** The item with `change` made to every text in it, and to nothing that code wrote. */
export const withTexts = (
  item: Item,
  change: (text: string) => string,
  project: (name: string) => string = (name) => name,
) => Item.parse(mapText(Item, item, change, project));

/** The other items this one names. */
export function idsOf({ id: _, ...item }: Item): string[] {
  const option = Item.options.find(({ shape }) => shape.kind.value === item.kind);
  return option ? [...new Set(idsIn(option, item))] : [];
}

function idsIn(schema: z.ZodType, value: unknown): string[] {
  if (schema === Id) return typeof value === "string" ? [value] : [];
  if (schema instanceof z.ZodOptional) return idsIn(schema.unwrap() as z.ZodType, value);
  if (schema instanceof z.ZodArray && Array.isArray(value))
    return value.flatMap((one) => idsIn(schema.element as z.ZodType, one));
  if (!(schema instanceof z.ZodObject) || typeof value !== "object" || value === null) return [];
  const shape: Record<string, z.ZodType> = schema.shape;
  return Object.entries(value).flatMap(([name, one]) => idsIn(shape[name] ?? z.unknown(), one));
}

/** Every text in the item that a person or a model could have written. */
export function textsOf(item: Item): string[] {
  const texts: string[] = [];
  mapText(Item, item, (text) => {
    texts.push(text);
    return text;
  });
  return texts;
}

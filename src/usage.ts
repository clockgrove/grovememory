/**
 * What the memory does, as events its owner can count: one JSON line each, in one file for each UTC
 * day and source, at `events/<day>/<source>.ndjson` in the folder GROVEMEMORY_USAGE_DIR names. The
 * day's summary stands beside them at `daily/<day>.json`.
 *
 * An event holds ids, counts, times, kinds, model names and dollars, and never a text: no message,
 * sentence, search words, path or name. Each field's schema here takes nothing else.
 */
import { VERSION } from "./version.ts";
import { z } from "zod";
import { byTime } from "./order.ts";
import { OF_AN_EVENT } from "./doubt.ts";
import { kindOf } from "./failure.ts";
import { HOW, Id, Item, Model as ModelId, SAYS, Time } from "./items.ts";
import type { NewItem } from "./record.ts";
import type { Storage } from "./storage.ts";

/** The hook, what keeps the record up to date, the tools, and the page. */
export const Source = z.enum(["hook", "feeder", "server", "page"]);
export type Source = z.infer<typeof Source>;

const Count = z.int().min(0);
/** As the agent's program names a session or a call: no space, so never a title. */
export const Name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
/** A word of this code, such as a step's or a tool's name. */
const Word = z.string().regex(/^[A-Za-z][A-Za-z_]*$/);
/** Allow a maker prefix, but never a drive path or a series of folders. */
const Model = ModelId.regex(/^(?:[^/:]+\/)?[a-z0-9][^/]*$/);
/** As `kindOf` gives it, after `GitHub, ` when that gave no answer. */
const Failure = z.string().regex(/^(GitHub, )?(unknown error|[A-Za-z_]\w*)(, status \d{3})?$/);
/** Symbolic codes from Node and its HTTP client. */
export const NetworkCode = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);
const RequestKind = z.enum(["readFiles", "readItems", "writeFile", "writeItem"]);
export type RequestKind = z.infer<typeof RequestKind>;
/** `due`: the event has happened, and what the decision says to do then is still to be done. */
const Answer = z.enum(OF_AN_EVENT);
/** What each model answered. */
const Judged = z.array(z.strictObject({ model: Model, answer: Answer }));

const program = z
  .string()
  .regex(/^(?:\d+\.\d+\.\d+|[a-f0-9]{64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/)
  .optional();
const judgement = {
  program,
  wording: z
    .string()
    .regex(/^(?:[a-z]+)?\d+$/)
    .optional(),
};
const Omission = z.strictObject({
  kind: z.enum(["decision", "message"]),
  id: Id,
  reason: z.enum(["space", "relevance"]),
});
export type Omission = z.infer<typeof Omission>;
const Draw = z.strictObject({
  decision: Id,
  eligible: z.boolean(),
  reason: z
    .enum(["holdsBack", "until", "due", "owner", "changes", "own", "unread", "unclear", "tool"])
    .optional(),
  chance: z.number().min(0).max(1),
  holdBack: z.boolean(),
  cost: z.enum(["unjudged", "low", "protected"]),
  run: Time.optional(),
});
export type Draw = z.infer<typeof Draw>;

const common = {
  /** When it happened. */
  at: Time,
  source: Source,
  v: z.literal(1),
};
const kind = <K extends string, S extends z.ZodRawShape>(name: K, fields: S) =>
  z.strictObject({ ...common, kind: z.literal(name), ...fields });

export const Event = z.discriminatedUnion("kind", [
  /** A message was taken in. `redacted` counts its placeholders by type. */
  kind("message_in", {
    id: Id,
    session: Name,
    saidAt: Time,
    redacted: z.record(z.string().regex(/^[a-z-]+$/), Count),
  }),
  /** A paid lookup. A call id distinguishes equal charges in the same millisecond. */
  kind("hook_charge", {
    saved: z.boolean().optional(),
    call: Name,
    model: Model,
    usd: z.number().positive(),
  }),
  /** The record did not take an item. An item tried again can have several refusals. */
  kind("item_refused", {
    id: Id,
    item: z.enum(Item.options.map(({ shape }) => shape.kind.value)),
    why: Failure,
  }),
  /** One step of a run of `src/dream.ts`, with what failed each time it was tried. */
  kind("dream_step", {
    tracked: z.literal(true).optional(),
    run: Id,
    step: Word,
    did: Count,
    seconds: z.number().min(0),
    models: z.array(
      z.strictObject({ model: Model, calls: Count, characters: Count, usd: z.number().min(0) }),
    ),
    failed: z.record(Failure, Count),
  }),
  /** Whether a decision does this to the one named in `to`, or its event has happened. */
  kind("judged", {
    ...judgement,
    question: z.enum([...HOW, "happened"]),
    decision: Id,
    to: Id.optional(),
    answers: Judged,
    result: Answer,
  }),
  /** The memory learned, at `at`, that a decision was over since `endedAt`. */
  kind("decision_ended", {
    decision: Id,
    endedAt: Time,
    by: z.enum(["person", "tap", "evidence", "github"]),
  }),
  /**
   * The hook gave a session messages typed to others, and decisions as holding. `left` is how many
   * messages did not fit.
   */
  kind("told", {
    program,
    session: Name,
    on: Word,
    relevance: z.strictObject({ model: Model, wording: z.string().regex(/^r\d+$/) }).optional(),
    omitted: z.array(Omission).optional(),
    draws: z.array(Draw).optional(),
    comparisonOff: z.literal(true).optional(),
    messages: z.array(Id),
    decisions: z.array(Id).optional(),
    characters: Count,
    left: Count,
  }),
  /**
   * A tool answered. `decisions` were given as holding, and `others` as how they stand. `call` is the
   * agent program's own id of the call, which its log has too.
   */
  kind("served", {
    program,
    tool: Word,
    session: Name.optional(),
    call: Name.optional(),
    decisions: z.array(Id),
    others: z.array(Id),
    ms: Count,
    characters: Count,
  }),
  /** `characters` is the length of the words, and `hits` what was found for them. */
  kind("searched", {
    program,
    session: Name.optional(),
    call: Name.optional(),
    characters: Count,
    hits: z.array(Id),
    /** Items actually returned, including decisions inside results. */
    shown: z.array(Id).optional(),
    scores: z.array(z.number()).optional(),
    keywordOnly: z.array(Count).optional(),
    model: Model.optional(),
    search: z.uuidv4().optional(),
  }),
  /**
   * A session named by its id a decision, or a message that the hook told, after it was given that:
   * by the call, or without one by the hook.
   */
  kind("cited", {
    session: Name,
    decision: Id.optional(),
    message: Id.optional(),
    call: Name.optional(),
  }),
  /** The person said a decision again while it held. */
  kind("repeated", { session: Name, message: Id, decision: Id }),
  /** One blind reading. A third is needed only for fields on which the first two disagree. */
  kind("assessment", {
    program,
    wording: z.enum(["s2", "s3", "s4", "s5"]),
    workDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    passages: z.array(z.tuple([Count, Count])).optional(),
    corrected: z.boolean().optional(),
    loss: z.boolean().optional(),
    restriction: z.boolean().optional(),
    session: Name,
    extract: Id,
    subject: Id,
    role: z.enum(["one", "other", "third", "empty"]),
    model: Model,
    answer: z.enum(["by", "against", "unrelated", "unclear", "did", "didnt"]),
    changed: z.boolean().optional(),
    validity: z.enum(["holds", "over", "never", "unclear"]),
  }),
  /**
   * Whether a message corrected its session for going against a decision it had been given, as models
   * judged it. Without a decision none was named, and the answer is no.
   */
  kind("ignored", {
    ...judgement,
    session: Name,
    message: Id,
    decision: Id.optional(),
    answers: Judged,
    result: Answer,
  }),
  /** Whether a session did the work of a message that was for another one, as models judged it. */
  kind("crossed", { ...judgement, session: Name, message: Id, answers: Judged, result: Answer }),
  /**
   * Whether a message of before the memory corrected its session for going against an earlier
   * decision, as models judged it. Without a decision none was named, and the answer is no.
   */
  kind("against", {
    ...judgement,
    session: Name,
    message: Id,
    decision: Id.optional(),
    answers: Judged,
    result: Answer,
  }),
  /** Both readers saw a delivery change the session's action. */
  kind("acted", {
    ...judgement,
    session: Name,
    item: Id,
    given: Time,
    models: z.tuple([Model, Model]).optional(),
  }),
  /** A day with only stale deliveries has no ignored verdict to mark it complete. */
  kind("effects_checked", { session: Name, message: Id }),
  /** The owner expanded the case of this extract or historical correcting message. */
  kind("opened", { message: Id }),
  /** The owner corrected a decision with a tap. */
  kind("correction", {
    id: Id,
    decision: Id,
    says: z.enum(SAYS),
  }),
  /** A part of the memory was at work. */
  kind("health", {
    /** A successful attempt at this work, even if other work still fails. */
    completed: Word.optional(),
    /** The session that the hook looked for. */
    session: Name.optional(),
    ms: Count.optional(),
    batchMs: Count.optional(),
    strays: Count.optional(),
    skipped: z.strictObject({ id: Id, why: z.enum(["unreadable", "newer"]) }).optional(),
    /** How many items the record has. */
    items: Count.optional(),
    /** What a run left. Null when it cannot be told; `oldest` is when the first of them was said. */
    behind: z
      .array(z.strictObject({ step: Word, waiting: Count.nullable(), oldest: Time.optional() }))
      .optional(),
    /** Every log as it was then has been read for what sessions cited. */
    citedTo: Time.optional(),
  }),
  /** Something could not be done. */
  kind("failure", {
    tracked: z.boolean().optional(),
    where: Word,
    session: Name.optional(),
    why: Failure,
    code: NetworkCode.optional(),
    request: RequestKind.optional(),
  }),
]);
export type Event = z.infer<typeof Event>;
export type EventOf<K extends Event["kind"]> = Extract<Event, { kind: K }>;

type Unsourced<T> = T extends Event ? Omit<T, "at" | "source" | "v"> & { at?: string } : never;
/** An event as it is reported. One without a time happened now. */
export type NewEvent = Unsourced<Event>;

export interface Events {
  /** By when they happened. */
  events: Event[];
  /** The day of each line that is no event: it was written in part, or by something else. */
  damaged: string[];
}

export class Usage {
  readonly storage: Storage;
  readonly #source: Source;

  readonly #program: () => string;

  constructor(storage: Storage, source: Source, program: () => string = () => VERSION) {
    this.#program = program;
    this.storage = storage;
    this.#source = source;
  }

  /**
   * Writes events down. It never throws, as what is counted must not stop what is done: it says on
   * stderr what kind of failure kept one from being written.
   */
  async add(...events: NewEvent[]): Promise<void> {
    await this.#write(events, async (_, lines) => lines);
  }

  /** For the record, which says here what it did not take. */
  readonly refused = ({ id, kind: item }: NewItem, error: unknown) =>
    this.add({ kind: "item_refused", id, item, why: kindOf(error) });

  /**
   * The same for events that are worked out from the record and the logs each time anew. Those that
   * are there already are not written again. False when the storage did not take them.
   */
  async addNew(events: readonly NewEvent[]): Promise<boolean> {
    return this.#write(events, async (path, lines) => {
      // Reconstructing a judgement after an upgrade must not count it twice.
      const identity = (line: string) => {
        if (!line.includes('"kind":"judged"')) return line;
        try {
          const { program: _program, wording: _wording, ...event } = JSON.parse(line);
          return JSON.stringify(event);
        } catch {
          return line;
        }
      };
      const there = new Set((await this.storage.read(path))?.split("\n").map(identity));
      return [...new Set(lines)].filter((line) => !there.has(identity(line)));
    });
  }

  async #write(
    events: readonly NewEvent[],
    pick: (path: string, lines: string[]) => Promise<string[]>,
  ): Promise<boolean> {
    const say = (error: unknown) =>
      console.error(`GroveMemory could not write down what it did: ${kindOf(error)}`);
    try {
      const whole = events.flatMap((event) => {
        const { at = new Date().toISOString(), kind, ...fields } = event;
        const made = Event.safeParse({
          at,
          kind,
          source: this.#source,
          v: 1,
          ...(("answers" in event || kind === "acted") && {
            program: this.#program(),
            wording: kind === "judged" ? "0" : kind === "against" ? "s1" : "s2",
          }),
          ...((kind === "assessment" ||
            kind === "told" ||
            kind === "served" ||
            kind === "searched") && {
            program: this.#program(),
          }),
          ...fields,
          // Older writers did not consistently record matching successes.
          ...((kind === "failure" || kind === "dream_step") && { tracked: event.tracked ?? true }),
        });
        if (!made.success) say(made.error);
        return made.success ? [made.data] : [];
      });
      for (const [day, some] of Map.groupBy(whole, ({ at }) => at.slice(0, 10))) {
        const path = `events/${day}/${this.#source}.ndjson`;
        const lines = await pick(
          path,
          some.map((event) => JSON.stringify(event)),
        );
        if (lines.length) await this.storage.append(path, `${lines.join("\n")}\n`);
      }
      return true;
    } catch (error) {
      say(error);
      if (events.some(({ kind }) => kind === "hook_charge"))
        await this.add({ kind: "failure", where: "hook_spending", why: kindOf(error) });
      return false;
    }
  }

  /** Every event of every source. Two lines of one file that are the same are one event. */
  async events(include: (path: string) => boolean = () => true): Promise<Events> {
    const events: Event[] = [];
    const damaged: string[] = [];
    for (const path of (await this.storage.list("events")).filter(include))
      for (const line of new Set((await this.storage.read(path))?.split("\n")))
        try {
          if (line) events.push(Event.parse(JSON.parse(line)));
        } catch {
          damaged.push(path.split("/")[1] ?? "");
        }
    events.sort(byTime);
    return { events, damaged };
  }
}

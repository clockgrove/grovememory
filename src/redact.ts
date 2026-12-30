/**
 * Takes private values out of text before anything is saved, indexed or sent away.
 *
 * Each becomes `[type:hash]`, where the hash is made with a key that stays on this machine: one
 * value always gives one placeholder, and without the key nobody can guess it back. Values with a
 * known shape go first, here. Only what is left is read for names, and then once more by the filter.
 * If any step fails, `redact` throws, and so nothing is saved. A `SetupError` means that every text
 * will fail until the settings are put right; any other error is about this one.
 */
import { createHmac } from "node:crypto";
import { type Found, findFormats } from "./formats.ts";
import { SetupError } from "./failure.ts";
import { projectName } from "./items.ts";
import { whole } from "./names.ts";

/** What the last step found, copied exactly from the text. */
export interface Candidate {
  type: "person" | "address";
  value: string;
}

/**
 * Reads text for what has no shape. It gets text whose credentials and numbers are already gone.
 * Each step throws when it cannot be done, with an error that quotes nothing.
 */
export interface NameFinder {
  /** Everything that may be the name of a person or a postal address. */
  find(text: string): Promise<string[]>;
  /** Those that are private: a real person's, and not a product's, a project's or a character's. */
  filter(text: string, candidates: string[]): Promise<Candidate[]>;
}

export interface Settings {
  key: Buffer;
  /** Words and phrases that are never removed. */
  keep: string[];
  /** Words and phrases that always are, in any case, before any model reads the text. */
  remove: string[];
  names: NameFinder;
}

/** What stands where a private value was. Its first part is the value's type. */
export const PLACEHOLDER =
  /(\[(?:secret|email|phone|ip|card|iban|id-number|user|person|address|private):[\da-f]{10}\])/;

const tokens = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** Whether words from the list, one after another, make up all of the text. */
function isListed(text: string, phrases: Set<string>) {
  const parts = tokens(text);
  const reached = [true];
  for (let end = 1; end <= parts.length; end++)
    reached[end] = parts.some(
      (_, from) => from < end && reached[from] && phrases.has(parts.slice(from, end).join(" ")),
    );
  return parts.length > 0 && reached[parts.length] === true;
}

/** Changes the text between placeholders, which are never read as text or changed. */
const between = (text: string, change: (part: string) => string) =>
  text
    .split(PLACEHOLDER)
    .map((part, at) => (at % 2 ? part : change(part)))
    .join("");

export class Redactor {
  readonly #load: () => Promise<Settings>;
  #loading:
    | Promise<Settings & { phrases: Set<string>; projects: ReturnType<typeof projectNames> }>
    | undefined;

  /** What the list kept, by the placeholder it would have had. Nothing private is in it. */
  readonly #released = new Map<string, string>();

  /** `load` runs at the first use, and again after it fails. */
  constructor(load: () => Promise<Settings>) {
    this.#load = load;
  }

  #settings() {
    this.#loading ??= this.#load().then(
      (settings) => ({
        ...settings,
        projects: projectNames(settings.key, settings.remove),
        phrases: new Set(settings.keep.map((word) => tokens(word).join(" "))),
      }),
      (cause) => {
        this.#loading = undefined;
        throw new SetupError(`Redaction is not set up: ${cause.message}`, { cause });
      },
    );
    return this.#loading;
  }

  async projects() {
    return (await this.#settings()).projects;
  }

  /**
   * Tells keys apart without giving anything away about this one. Undefined when it has none, as it
   * makes no placeholders.
   */
  async keyName(): Promise<string | undefined> {
    return hash((await this.#settings()).key, "the name of this key");
  }

  /** Puts back what this redactor has seen the list keep. */
  restore(text: string): string {
    return text
      .split(PLACEHOLDER)
      .map((part) => this.#released.get(part) ?? part)
      .join("");
  }

  /**
   * The texts of one item. A value found in one of them is taken out of them all, and so are those in
   * `known`, where what is found is added. Without `readNames` no model is asked.
   */
  async redact(
    texts: readonly string[],
    {
      readNames = true,
      known = new Map<string, string>(),
      formats = new Map<number, Found[]>(),
    } = {},
  ): Promise<string[]> {
    const { key, keep, phrases, remove, names } = await this.#settings();
    /** The placeholder of a value, or nothing when the list keeps it. */
    const mark = (type: Found["type"], value: string) => {
      const placeholder = `[${type}:${hash(key, value)}]`;
      if (!phrases.has(tokens(value).join(" "))) return placeholder;
      this.#released.set(placeholder, value);
      return undefined;
    };

    let done = texts.map((text, index) => {
      let [out, last] = ["", 0];
      const before = [...text.matchAll(new RegExp(PLACEHOLDER, "g"))];
      const isDone = (start: number, end: number) =>
        before.some((match) => start < match.index + match[0].length && end > match.index);
      for (const { type, start, end } of formats.get(index) ?? findFormats(text)) {
        const value = text.slice(start, end);
        const placeholder = isDone(start, end) ? undefined : mark(type, value);
        if (!placeholder) continue;
        if (type === "secret" && value.length >= 8 && /\d/.test(value))
          known.set(value, placeholder);
        out += text.slice(last, start) + placeholder;
        last = end;
      }
      return out + text.slice(last);
    });
    done = replaceAll(done, known);
    if (remove.length) {
      const listed = new RegExp(longestFirst(remove).map(whole).join("|"), "giu");
      const hide = (value: string) => `[private:${hash(key, value)}]`;
      done = done.map((text) => between(text, (part) => part.replace(listed, hide)));
    }

    if (!readNames) return done;

    // Read together: one text often tells who another is about.
    const text = done.join("\n\n");
    // What is not in the text cannot be taken out of it.
    const found = new Set(/\p{L}/u.test(text) ? await names.find(text) : []);
    const open = [...found].filter((value) => {
      if (!value.trim() || !text.split(PLACEHOLDER).some((part) => part.includes(value)))
        return false;
      if (!isListed(value, phrases)) return true;
      for (const type of ["person", "address"])
        this.#released.set(`[${type}:${hash(key, value)}]`, value);
      return false;
    });
    const people = new Map<string, string>();
    for (const { type, value } of open.length ? await names.filter(text, open) : [])
      people.set(value, `[${type}:${hash(key, value)}]`);
    for (const [value, placeholder] of people) known.set(value, placeholder);
    const parts = new Set([...people.keys()].flatMap(tokens));
    return replaceAll(
      done,
      people,
      keep.filter((phrase) => tokens(phrase).some((word) => parts.has(word))),
    );
  }
}

const hash = (key: Buffer, value: string) =>
  createHmac("sha256", key).update(value).digest("hex").slice(0, 10);

/** The same project gets the same name in every item, even when redacted again. */
export function projectNames(key: Buffer, remove: string[]) {
  const separators = (name: string) => name.replace(/[._-]+/g, "-");
  const phrases = remove.flatMap((word) => {
    const normalized = projectName(word);
    return normalized && /[\p{L}\p{N}]/u.test(normalized) ? [word, separators(normalized)] : [word];
  });
  const listed = phrases.length
    ? new RegExp(longestFirst(new Set(phrases)).map(whole).join("|"), "iu")
    : undefined;
  const identity = (name: string) =>
    /^-[a-f0-9]{10}-$/.test(name) ? name : `-${hash(key, name)}-`;
  return Object.assign(
    (name: string) =>
      listed && (listed.test(name) || listed.test(separators(name))) ? identity(name) : name,
    {
      identity,
    },
  );
}

const longestFirst = (values: Iterable<string>) => [...values].sort((a, b) => b.length - a.length);

/** Puts each value's placeholder in its place, the longest value first, but not inside a phrase to keep. */
function replaceAll(texts: string[], values: Map<string, string>, keep: string[] = []) {
  // Most of what was found stands nowhere else, and a pattern of all would be long and slow.
  const left = [...values.keys()].filter((value) => texts.some((text) => text.includes(value)));
  if (!left.length) return texts;
  const phrases = longestFirst(keep).map((phrase) => `(?i:${whole(phrase)})`);
  const any = new RegExp([...phrases, ...longestFirst(left).map(whole)].join("|"), "gu");
  return texts.map((text) => between(text, (part) => part.replace(any, (v) => values.get(v) ?? v)));
}

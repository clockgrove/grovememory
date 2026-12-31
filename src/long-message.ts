import { findFormats, type Found } from "./formats.ts";
import { lineStart, startsLine } from "./lines.ts";
import { NAME_OVERLAP } from "./names.ts";
import { PLACEHOLDER } from "./redact.ts";

const HALF = 2000;
const MARK = "[pasted] ";

interface Part {
  text: string;
  formats?: Found[];
}

// Only on the way from a log to redaction. Object spreads keep it, JSON and the item schema don't.
const original = Symbol("around the message cuts");
export interface LongMessage {
  [original]?: { length: number; pictures: string; parts: Part[]; dropped?: Part };
}

function tail(text: string, from: number) {
  const start = lineStart(text, from);
  let mark = "";
  if (from > start && text.startsWith(MARK, start) && !startsLine(text.slice(from))) {
    mark = MARK;
    from = Math.max(from, start + MARK.length);
  }
  return mark + text.slice(from).replace(/^[\uDC00-\uDFFF]/, "");
}

// A cut never leaves half of a character that takes two units. It is copied, as a slice would keep all
// that it was cut from in memory for as long as itself.
export const opening = (text: string, size: number) =>
  Buffer.from(text.slice(0, size).replace(/[\uD800-\uDBFF]$/, "")).toString();

function outsidePlaceholder(text: string, cut: number, side: "left" | "right") {
  for (const match of text.matchAll(new RegExp(PLACEHOLDER, "g"))) {
    const end = match.index + match[0].length;
    if (match.index < cut && end > cut) return side === "left" ? match.index : end;
  }
  return cut;
}

function ends(length: number, parts: Part[], first: string, last?: string) {
  // Replacements can shrink either end. Never spend the name finder's overlap
  // on output, even when the remaining text would fit in full.
  const reserve = (part?: Part) => Math.max(0, (part?.text.length ?? 0) - HALF);
  const end = last ?? first;
  const middle = last === undefined ? Math.ceil(first.length / 2) : first.length;
  const right = Math.max(0, end.length - HALF, last === undefined ? middle : reserve(parts[1]));
  const kept = tail(end, outsidePlaceholder(end, right, "right"));
  const left = Math.max(
    0,
    Math.min(
      HALF,
      last === undefined ? middle : first.length - reserve(parts[0]),
      2 * HALF - kept.length,
    ),
  );
  return (
    opening(first, outsidePlaceholder(first, left, "left")) +
    `\n[cut from ${length} characters]\n` +
    kept
  );
}

/** Give the name finder its usual overlap at each cut. Check formats on the whole
 * message first, as even a key block longer than that overlap must disappear. */
function aroundCuts(body: string): { parts: Part[]; dropped?: Part } {
  let left = HALF + NAME_OVERLAP;
  let right = body.length - left;
  if (right <= left) return { parts: [{ text: Buffer.from(body).toString() }] };
  const formats = findFormats(body);
  for (const { start, end } of formats) {
    // Even a short value can depend on a label far away in the discarded middle.
    if (start < left && end > HALF) left = start;
    if (start < body.length - HALF && end > right) right = end;
  }
  // Copy both slices so queued messages don't retain the omitted middle.
  const first = opening(body, left);
  const last = Buffer.from(tail(body, right)).toString();
  // Account for a restored paste mark or a dropped surrogate in the tail.
  const offset = body.length - last.length;
  // A value known by its label in the middle can stand alone in either end.
  const dropped: Required<Part> = { text: "", formats: [] };
  for (const { type, start, end } of formats) {
    if (type !== "secret" || start < left || end > right) continue;
    const from = dropped.text.length;
    dropped.text += `${Buffer.from(body.slice(start, end))}\n`;
    dropped.formats.push({ type, start: from, end: from + end - start });
  }
  return {
    parts: [
      { text: first, formats: formats.filter(({ end }) => end <= first.length) },
      {
        text: last,
        formats: formats
          .filter(({ start }) => start >= right)
          .map(({ type, start, end }) => ({ type, start: start - offset, end: end - offset })),
      },
    ],
    dropped: dropped.text ? dropped : undefined,
  };
}

export function messageText(
  body: string,
  pictures: string,
  matchesSaved?: (text: string) => boolean,
) {
  const length = body.length;
  if (length <= 2 * HALF) return { text: body + pictures, cut: false };
  if (matchesSaved) {
    const text = opening(body, 2 * HALF) + `\n[cut from ${length} characters]` + pictures;
    if (matchesSaved(text)) return { text, cut: true };
  }
  const { parts, dropped } = aroundCuts(body);
  return {
    text: ends(length, parts, parts[0]?.text ?? "", parts[1]?.text) + pictures,
    cut: true,
    [original]: { length, pictures, parts, dropped },
  };
}

/** Redact the extra context together with the other fields, then keep only the two ends. */
export async function redactMessage(
  message: { text: string } & LongMessage,
  fields: string[],
  redact: (fields: string[], formats?: Map<number, Found[]>) => Promise<string[]>,
) {
  const full = message[original];
  const at = full ? fields.indexOf(message.text) : -1;
  if (!full || at < 0) return redact(fields);
  const formats = new Map<number, Found[]>();
  const parts = full.dropped ? [...full.parts, full.dropped] : full.parts;
  const texts = parts.map(({ text, formats: found }, index) => {
    if (found) formats.set(at + index, found);
    return text;
  });
  const safe = await redact(fields.toSpliced(at, 1, ...texts), formats);
  const [first = "", last] = safe.splice(at, parts.length);
  safe.splice(at, 0, ends(full.length, full.parts, first, last) + full.pictures);
  return safe;
}

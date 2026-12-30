import { findFormats } from "./formats.ts";
import { lineStart, startsLine } from "./lines.ts";
import { NAME_OVERLAP } from "./names.ts";
import { PLACEHOLDER } from "./redact.ts";

const HALF = 2000;
const MARK = "[pasted] ";

// Only on the way from a log to redaction. Object spreads keep it, JSON and the item schema don't.
const original = Symbol("around the message cuts");
export interface LongMessage {
  [original]?: { length: number; pictures: string; parts: string[] };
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

function head(text: string, until: number) {
  return text.slice(0, until).replace(/[\uD800-\uDBFF]$/, "");
}

function outsidePlaceholder(text: string, cut: number, side: "left" | "right") {
  for (const match of text.matchAll(new RegExp(PLACEHOLDER, "g"))) {
    const end = match.index + match[0].length;
    if (match.index < cut && end > cut) return side === "left" ? match.index : end;
  }
  return cut;
}

function ends(length: number, first: string, last?: string) {
  const end = last ?? first;
  const middle = last === undefined ? Math.ceil(first.length / 2) : first.length;
  const right = Math.max(0, end.length - HALF, last === undefined ? middle : 0);
  const kept = tail(end, outsidePlaceholder(end, right, "right"));
  const left = Math.min(HALF, middle, 2 * HALF - kept.length);
  return (
    head(first, outsidePlaceholder(first, left, "left")) +
    `\n[cut from ${length} characters]\n` +
    kept
  );
}

/** Give the name finder its usual overlap at each cut. Check formats on the whole
 * message first, as even a key block longer than that overlap must disappear. */
function aroundCuts(body: string) {
  let left = HALF + NAME_OVERLAP;
  let right = body.length - left;
  if (right <= left) return [Buffer.from(body).toString()];
  for (const { start, end } of findFormats(body)) {
    // Even a short value can depend on a label far away in the discarded middle.
    if (start < left && end > HALF) left = start;
    if (start < body.length - HALF && end > right) right = end;
  }
  // Copy both slices so queued messages don't retain the omitted middle.
  return [head(body, left), tail(body, right)].map((part) => Buffer.from(part).toString());
}

export function messageText(body: string, pictures: string) {
  const length = body.length;
  if (length <= 2 * HALF) return { text: body + pictures, cut: false };
  const parts = aroundCuts(body);
  return {
    text: ends(length, parts[0] ?? "", parts[1]) + pictures,
    cut: true,
    [original]: { length, pictures, parts },
  };
}

/** Redact the extra context together with the other fields, then keep only the two ends. */
export async function redactMessage(
  message: { text: string } & LongMessage,
  fields: string[],
  redact: (fields: string[]) => Promise<string[]>,
) {
  const full = message[original];
  const at = full ? fields.indexOf(message.text) : -1;
  if (!full || at < 0) return redact(fields);
  const safe = await redact(fields.toSpliced(at, 1, ...full.parts));
  const [first = "", last] = safe.splice(at, full.parts.length);
  safe.splice(at, 0, ends(full.length, first, last) + full.pictures);
  return safe;
}

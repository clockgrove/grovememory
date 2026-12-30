import { lineStart, startsLine } from "./lines.ts";
import { PLACEHOLDER } from "./redact.ts";

const HALF = 2000;
const MARK = "[pasted] ";

// Only on the way from a log to redaction. Object spreads keep it, JSON and the item schema don't.
const original = Symbol("before the message cut");
export interface LongMessage {
  [original]?: { body: string; pictures: string };
}

/** Both the log preview and the redacted text use the count before redaction. */
function ends(text: string, length: number) {
  let left = Math.min(HALF, Math.ceil(text.length / 2));
  let right = Math.max(left, text.length - HALF);
  // A replacement can span either cut. Never keep a broken placeholder.
  for (const match of text.matchAll(new RegExp(PLACEHOLDER, "g"))) {
    const end = match.index + match[0].length;
    if (match.index < left && end > left) left = match.index;
    if (match.index < right && end > right) right = end;
  }
  const start = lineStart(text, right);
  let mark = "";
  if (right > start && text.startsWith(MARK, start) && !startsLine(text.slice(right))) {
    mark = MARK;
    right = Math.max(right, start + MARK.length);
    left = Math.min(left, HALF - MARK.length);
  }
  const head = text.slice(0, left).replace(/[\uD800-\uDBFF]$/, "");
  const tail = text.slice(right).replace(/^[\uDC00-\uDFFF]/, "");
  return `${head}\n[cut from ${length} characters]\n${mark}${tail}`;
}

export function messageText(body: string, pictures: string) {
  if (body.length <= 2 * HALF) return { text: body + pictures, cut: false };
  return { text: ends(body, body.length) + pictures, cut: true, [original]: { body, pictures } };
}

/** Redact whole values even when a cut would hide what identifies a secret or a name. */
export function beforeCut(message: { text: string } & LongMessage) {
  const full = message[original];
  return {
    text: full?.body ?? message.text,
    finish: (safe: string) => (full ? ends(safe, full.body.length) + full.pictures : safe),
  };
}

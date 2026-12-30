/** Marks text that others wrote, line by line, so that no line of it reads as the program's own. */

/** Every character that a terminal or a model may take for the end of a line. */
const LINE_END = String.raw`(?:\r\n|[\n\v\f\r\u0085\u2028\u2029])`;
const EVERY_END = new RegExp(LINE_END, "g");
const AT_THE_END = new RegExp(`${LINE_END}$`);
const AT_THE_START = new RegExp(`^${LINE_END}`);

/** Each line of the text begins with the mark. Nothing in a line can end it. */
export const markLines = (mark: string, text: string) =>
  `${mark} ${text.replace(EVERY_END, (end) => `${end}${mark} `)}`;

export const endsLine = (text: string) => AT_THE_END.test(text);
export const startsLine = (text: string) => AT_THE_START.test(text);

/** Start of the line containing the character at the cut. */
export function lineStart(text: string, cut: number) {
  let start = 0;
  for (const end of text.matchAll(EVERY_END)) {
    if (end.index >= cut) break;
    start = end.index + end[0].length;
  }
  return start;
}

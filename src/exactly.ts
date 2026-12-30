/**
 * The part of `text` that a model quoted, or nothing when it is not in there. It may have changed how
 * the words are spaced or which form of quotation mark they have, or left out the marks that make
 * words bold.
 */
export function exactly(quote: string, text: string): string | undefined {
  const pattern = quote
    .trim()
    .split(/(\s+|["“”]|['‘’]|\*\*|)/u)
    .filter(Boolean)
    .map((part) => {
      if (/^\s+$/.test(part)) return "\\s+";
      if (/^["“”]$/.test(part)) return '["“”]';
      if (/^['‘’]$/.test(part)) return "['‘’]";
      return RegExp.escape(part);
    })
    .join("(?:\\*\\*)?");
  return pattern ? new RegExp(pattern, "u").exec(text)?.[0] : undefined;
}

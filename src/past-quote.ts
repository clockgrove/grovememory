export function quote(text: string) {
  return "> " + text.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, "\n> ");
}

/** Stands between the words that a message answers and the message itself. */
export const typedLabel = "Typed:";

// Keep offsets in the original passage. Labels consume their original space
// even though a tool answer puts the words they introduce on a new line.
export function passage(
  answer: string,
  answering: string,
  body: string,
  status: string,
  result: string,
) {
  const fields = [
    { value: answering, label: false, before: answer.trimEnd() },
    { value: body, label: false, separate: true, before: answering && typedLabel },
    { value: status, label: true, separate: true },
    { value: result, label: false },
  ];
  let length = answer.length;
  const spans = fields
    .filter((field) => field.value)
    .map(({ value, label, separate, before }) => {
      if (length && separate) length++;
      const at = length;
      length += value.length;
      return { at, value, label, before };
    });
  function render(start = 0, end = length, shownTo = 0) {
    const lines = [];
    for (const { at, value, label, before } of spans) {
      const part = value.slice(Math.max(0, start - at), Math.max(0, end - at));
      if (!part) continue;
      if (before && shownTo <= at) lines.push(before);
      lines.push(label ? part.trimEnd() : quote(part));
    }
    return lines.join("\n");
  }
  return { length, render };
}

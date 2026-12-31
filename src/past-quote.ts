export function quote(text: string) {
  return "> " + text.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, "\n> ");
}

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
    { value: answer, label: true },
    { value: answering, label: false },
    { value: body, label: false, separate: true },
    { value: status, label: true, separate: true },
    { value: result, label: false },
  ];
  let length = 0;
  const spans = fields
    .filter((field) => field.value)
    .map(({ value, label, separate }) => {
      if (length && separate) length++;
      const at = length;
      length += value.length;
      return { at, value, label };
    });
  function render(start = 0, end = length) {
    const lines = [];
    for (const { at, value, label } of spans) {
      const part = value.slice(Math.max(0, start - at), Math.max(0, end - at));
      if (part) lines.push(label ? part.trimEnd() : quote(part));
    }
    return lines.join("\n");
  }
  return { length, render };
}

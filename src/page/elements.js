/**
 * What the page's views are made of: elements, times and numbers. An element is made by `h`, which
 * never reads markup, so that text from the record is only ever text.
 */
/** @typedef {Node | string | number | false | null | undefined} Child */

/**
 * An element. A string child becomes a text node, whatever is in it.
 * @param {string} name
 * @param {Record<string, unknown>} [has]
 * @param {(Child | Child[])[]} children
 */
export function h(name, has = {}, ...children) {
  const element = document.createElement(name);
  return fill(element, has, children);
}
/**
 * The same for a drawing.
 * @param {string} name
 * @param {Record<string, unknown>} has
 * @param {(Child | Child[])[]} children
 */
export const svg = (name, has, ...children) =>
  fill(document.createElementNS("http://www.w3.org/2000/svg", name), has, children);

/**
 * @template {Element} E
 * @param {E} element
 * @param {Record<string, unknown>} has
 * @param {(Child | Child[])[]} children
 */
function fill(element, has, children) {
  for (const [name, value] of Object.entries(has)) {
    if (value === undefined || (value === false && !name.startsWith("aria-"))) continue;
    if (typeof value === "function")
      element.addEventListener(name, /** @type {EventListener} */ (value));
    else element.setAttribute(name, String(value));
  }
  element.append(
    ...children
      .flat()
      .filter((child) => child !== undefined && child !== null && child !== false && child !== "")
      .map((child) => (child instanceof Node ? child : document.createTextNode(String(child)))),
  );
  return element;
}

/** The zone the owner's days are in, wherever the phone is. @type {string | undefined} */
let timeZone;
/** @param {string} zone */
export const setTimeZone = (zone) => {
  timeZone = zone;
};
/** @param {Intl.DateTimeFormatOptions} how */
const written = (how) => {
  /** @type {Map<string | undefined, Intl.DateTimeFormat>} */
  const formats = new Map();
  return (/** @type {string} */ time) => {
    const format = formats.get(timeZone) ?? new Intl.DateTimeFormat("en-US", { timeZone, ...how });
    formats.set(timeZone, format);
    return format.format(new Date(time));
  };
};
export const moment = written({
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
export const clock = written({ hour: "numeric", minute: "2-digit" });
export const date = written({ month: "short", day: "numeric" });
/** Of a day such as `2031-04-02`, which is the same day in every zone. */
export const dateOfDay = written({ month: "short", day: "numeric", timeZone: "UTC" });
/** @param {string} time */
export const ago = (time) => {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(time)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
};
/** Said anew as time goes by, without drawing the rest again. @param {string} time @param {(ago: string) => string} say */
export const since = (time, say) => {
  const element = h("span", { "data-since": time }, say(ago(time)));
  ticking.set(element, () => (element.textContent = say(ago(time))));
  return element;
};
/** @type {Map<Element, () => void>} */
const ticking = new Map();
setInterval(() => {
  for (const [element, tick] of ticking)
    if (element.isConnected) tick();
    else ticking.delete(element);
}, 5000);

export const count = new Intl.NumberFormat("en-US").format;
/** @param {number} usd */
export const dollars = (usd) => `$${usd.toFixed(2)}`;
/** @param {string} words */
export const named = (words) => words.charAt(0).toUpperCase() + words.slice(1);
/** @param {string} words */
export const quoted = (words) => `“${words}”`;

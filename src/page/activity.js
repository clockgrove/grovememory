/**
 * @import { Feed, Row } from "../page-data.ts"
 * @typedef {Feed["entries"][number]} Entry
 */
import { clock, dateOfDay, h, quoted, svg } from "./elements.js";

const paths = {
  named: "M3 9l4 4 8-9",
  told: "M4 8h9M9.5 4.5 13 8l-3.5 3.5",
  out: "M4.5 4.5l7 7M11.5 4.5l-7 7",
};
const labels = { named: "Named in its answer", told: "Told", out: "Left out" };
/** @param {keyof typeof paths} kind */
function mark(kind) {
  return svg(
    "svg",
    { class: "feed-mark " + kind, viewBox: "0 0 17 17", role: "img", "aria-label": labels[kind] },
    svg("path", { d: paths[kind] }),
  );
}
/** @param {number} score @param {boolean} [keyword] */
function bar(score, keyword) {
  const value = Math.max(0, score);
  const fraction = keyword ? value / (1 + value) : Math.min(1, value);
  const label = keyword ? "Keyword match" : "Match";
  return svg(
    "svg",
    { class: "match", viewBox: "0 0 100 12", role: "img", "aria-label": label + " " + score },
    svg("title", {}, label + " " + score),
    svg("rect", { width: fraction * 100, height: 12, rx: 6 }),
  );
}
/** @param {Entry} entry */
function why({ on, query, prompt }) {
  switch (on) {
    case "search_memory":
      if (query === undefined) return "Searched memory";
      return query ? "Searched: " + quoted(query) : "Searched memory · words unavailable";
    case "UserPromptSubmit":
      return prompt ? "You wrote: " + quoted(prompt) : "When you wrote";
    case "SessionStart":
      return "When it started";
    case "PostToolBatch":
    case "hook":
      return "While it worked";
    default:
      return "While it worked: " + on.replaceAll("_", " ");
  }
}

/** @param {Feed} data @param {string|undefined} only @param {Set<string>} open
 * @param {(id:string)=>void} flip @param {(row:Row)=>void} inspect
 * @param {(key:string)=>void} filter @param {(cursor:string)=>void} more @param {boolean} loading */
export function feed(data, only, open, flip, inspect, filter, more, loading) {
  const { counts, entries, decisions, most, today, yesterday, next } = data;
  /** @param {{id:string,text:string}} item @param {boolean} full */
  function subject({ id, text }, full) {
    const decision = Object.hasOwn(decisions, id) && decisions[id];
    return full && decision
      ? h("button", { class: "subject", click: () => inspect(decision) }, text)
      : h("span", {}, text);
  }
  /** @param {Entry} entry */
  function row(entry) {
    const { id, at, session, ms, given, omitted, out } = entry;
    const full = open.has(id);
    const first =
      only === "out" ? omitted : only === "named" ? given.filter((g) => g.named) : given;
    const show = full ? [...given, ...omitted] : first.slice(0, 2);
    const hints = [];
    if (!given.length) hints.push("Told nothing");
    if (first.length > 2) hints.push(first.length - 2 + " more");
    if (out && only !== "out") hints.push(out + " left out");
    const list = h(
      "span",
      { class: "subjects" },
      show.map((item) => {
        const kind = "reason" in item ? "out" : item.named ? "named" : "told";
        const reason =
          "reason" in item
            ? "Left out: " + (item.reason === "space" ? "no room" : "not about this")
            : full && item.named
              ? labels.named
              : "";
        return h(
          "span",
          { class: "subject-line " + kind },
          mark(kind),
          subject(item, full),
          "score" in item && item.score !== undefined && bar(item.score, item.keyword),
          "score" in item &&
            item.keyword &&
            item.score !== undefined &&
            h("small", { class: "keyword" }, "Keyword match " + item.score),
          reason && h("small", {}, reason),
        );
      }),
    );
    return h(
      "div",
      { class: "delivery" },
      h(
        "button",
        { class: "delivery-head", "data-key": id, "aria-expanded": full, click: () => flip(id) },
        h(
          "span",
          { class: "delivery-time" },
          h("b", {}, session),
          h(
            "time",
            { datetime: at },
            full &&
              ms !== undefined &&
              entry.on === "search_memory" &&
              (ms / 1000).toFixed(1) + " s · ",
            clock(at),
          ),
        ),
        h("span", { class: "trigger" }, why(entry)),
        !full && list,
        !full && hints.length > 0 && h("span", { class: "hint" }, hints.join(" · ")),
      ),
      full && list,
      full && !given.length && h("span", { class: "hint" }, "Told nothing"),
      full &&
        out > omitted.length &&
        h("span", { class: "hint" }, out - omitted.length + " left out: no room"),
    );
  }
  const keys = /** @type {const} */ (["told", "named", "out", "search"]);
  const days = Map.groupBy(entries, (e) => e.day);
  if (!days.size) days.set(today, []);
  return h(
    "div",
    { class: "feed" },
    h(
      "div",
      { class: "box totals", role: "group", "aria-label": "Today, tap to show only those" },
      keys.map((key, i) =>
        h(
          "button",
          {
            "aria-pressed": only === key,
            "data-key": "total-" + key,
            click: () => filter(only === key ? "" : key),
          },
          h("b", {}, counts[key]),
          h("span", {}, ["Told", "Named", "Left out", "Searches"][i]),
        ),
      ),
    ),
    ...Array.from(days, ([day, rows]) =>
      h(
        "section",
        {},
        h(
          "h2",
          { class: "hd" },
          day === today ? "Today" : day === yesterday ? "Yesterday" : dateOfDay(day),
        ),
        h(
          "div",
          { class: "box" },
          rows.length ? rows.map(row) : h("p", { class: "empty" }, "Nothing here."),
        ),
      ),
    ),
    next &&
      h(
        "button",
        { class: "more", disabled: loading, click: () => more(next) },
        loading ? "Loading" : "More entries",
      ),
    h("div", { class: "hd" }, h("h2", {}, "Told most this week"), h("small", {}, "Told · named")),
    h(
      "div",
      { class: "box" },
      most.length
        ? most.map((item) =>
            h(
              "div",
              { class: "frequent" },
              subject(item, true),
              h("span", {}, item.told, " · ", item.named),
            ),
          )
        : h("p", { class: "empty" }, "Nothing here."),
    ),
    h(
      "div",
      { class: "feed-key" },
      ...keys.slice(0, 3).map((key) => key !== "search" && h("span", {}, mark(key), labels[key])),
      h("span", {}, bar(0.7), "How well it matched"),
    ),
  );
}

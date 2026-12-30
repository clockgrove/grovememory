/** @import { Overview } from "../page-data.ts" */
import { dateOfDay, h, svg } from "./elements.js";

/** The owner's repeated decisions for each 100 messages, a point a day. @param {Overview["trend"]} trend */
export function chart(trend) {
  const points = trend.map(({ day, count, of }) => ({
    day,
    per: of > 0 ? (count / of) * 100 : undefined,
  }));
  const known = points.flatMap(({ day, per }) => (per === undefined ? [] : [{ day, per }]));
  const last = /** @type {{ day: string, per: number }} */ (known.at(-1));
  const [height, bottom, top, left] = [150, 128, 10, 26];
  const highest = Math.max(1, ...known.map(({ per }) => per));
  const step = [1, 2, 5, 10, 20, 50].find((step) => step * 2 >= highest) ?? 50;
  const drawing = svg("svg", {
    role: "img",
    "aria-label": `Repeated decisions per 100 messages: ${last.per.toFixed(1)} on ${dateOfDay(last.day)}`,
  });
  const tip = h("div", { class: "tip", hidden: "" });
  const plot = h("div", { class: "plot" }, drawing, tip);
  const lay = () => {
    const width = drawing.clientWidth || 300;
    const x = (/** @type {number} */ n) =>
      left + (n * (width - left - 5)) / Math.max(1, points.length - 1);
    const y = (/** @type {number} */ per) => bottom - (per / (step * 2)) * (bottom - top);
    const path = points
      .map(({ per }, n) => {
        if (per === undefined) return "";
        return `${n === 0 || points[n - 1]?.per === undefined ? "M" : "L"}${x(n)} ${y(per)}`;
      })
      .join("");
    const cross = svg("line", { class: "cross", y1: top, y2: bottom, visibility: "hidden" });
    const point = svg("circle", { class: "point", r: 4 });
    const show = (/** @type {number} */ n, isPicked = true) => {
      const { day, per } = points[n] ?? {};
      if (day === undefined || per === undefined) return;
      point.setAttribute("cx", String(x(n)));
      point.setAttribute("cy", String(y(per)));
      cross.setAttribute("x1", String(x(n)));
      cross.setAttribute("x2", String(x(n)));
      cross.setAttribute("visibility", isPicked ? "visible" : "hidden");
      tip.hidden = !isPicked;
      tip.textContent = `${per.toFixed(1)}  ${dateOfDay(day)}`;
      tip.style.left = `${Math.min(Math.max(0, x(n) - tip.offsetWidth / 2), width - tip.offsetWidth)}px`;
    };
    const rest = () =>
      show(
        points.findLastIndex(({ per }) => per !== undefined),
        false,
      );
    drawing.replaceChildren(
      ...[0, step, step * 2].flatMap((per) => [
        svg("line", { class: "grid", x1: left, x2: width, y1: y(per), y2: y(per) }),
        svg("text", { x: 0, y: y(per) + 4 }, per),
      ]),
      cross,
      svg("path", { class: "trend", d: path }),
      point,
      svg("text", { x: left, y: height - 3 }, dateOfDay(points[0]?.day ?? "")),
      svg("text", { class: "end", x: width, y: height - 3 }, dateOfDay(points.at(-1)?.day ?? "")),
    );
    rest();
    drawing.onpointermove = drawing.onpointerdown = (event) => {
      const from = drawing.getBoundingClientRect().left;
      const n = Math.round(
        ((event.clientX - from - left) / (width - left - 5)) * (points.length - 1),
      );
      show(Math.max(0, Math.min(points.length - 1, n)));
    };
    drawing.onpointerleave = rest;
  };
  sizes.disconnect();
  laying.set(drawing, lay);
  sizes.observe(drawing);
  return h(
    "div",
    { class: "chart" },
    h(
      "div",
      { class: "h" },
      h("span", {}, "Repeated decisions"),
      h("span", {}, "per 100 messages"),
    ),
    plot,
    h(
      "table",
      { class: "unseen" },
      h("caption", {}, "Repeated decisions per 100 messages"),
      known.map(({ day, per }) =>
        h("tr", {}, h("th", { scope: "row" }, dateOfDay(day)), h("td", {}, per.toFixed(1))),
      ),
    ),
  );
}
/** @type {WeakMap<Element, () => void>} */
const laying = new WeakMap();
const sizes = new ResizeObserver((all) => {
  for (const { target } of all) laying.get(target)?.();
});

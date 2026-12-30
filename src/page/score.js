/**
 * @import {Overview, Row} from "../page-data.ts"
 * @import {Point,Score} from "../score.ts"
 * @typedef {keyof Overview["segments"]} Key
 */
import { date, clock, dateOfDay, h, named, quoted, svg } from "./elements.js";

/** @type {Key[]} */
const order = ["helps", "right", "safe", "fresh"];
const labels = {
  helps: {
    unit: "comparisons",
    why: "Compares sessions that heard your decisions with sessions that didn’t.",
    raise: "Clarify decisions that sessions still go against.",
    yes: "Helped",
    no: "Didn’t help",
  },
  right: {
    unit: "cards",
    why: "Random spot checks show how often the memory got your decision right.",
    raise: "Answer spot checks and correct anything it misunderstood.",
    yes: "Confirmed",
    no: "Not confirmed",
  },
  safe: {
    unit: "uses",
    why: "When a reminder changed what a session did, was that change right?",
    raise: "Disconnect sessions that keep doing another session’s work.",
    yes: "Right use",
    no: "Wrong use",
  },
  fresh: {
    unit: "endings",
    why: "Checks whether a decision was still given to a session after it ended.",
    raise: "Tap Not any more when a decision ends.",
    yes: "Ended on time",
    no: "Given too late",
  },
};
/** @param {Key} key @param {Overview["segments"][Key]} part */
function sentence(key, { count, good, points, minimum }, blocked = false) {
  if (key === "helps" && blocked) return "Judge not reliable yet";
  if (points === null) return `${count} of ${minimum} ${labels[key].unit} so far`;
  return {
    helps: `Helped in ${good} of ${count} comparisons`,
    right: `You confirmed ${good} of ${count} cards`,
    safe: `${count - good} of ${count} uses were wrong`,
    fresh: `${count - good} of ${count} endings came too late`,
  }[key];
}

// Positions are hundredths of a turn, clockwise from twelve.
const grain = [106, 113, 120, 127, 134, 141, 148];
/** @param {number} r @param {number} a @param {number} b */
function arc(r, a, b) {
  const n = Math.max(2, Math.ceil((b - a) * 1.6));
  return (
    "M" +
    Array.from({ length: n + 1 }, (_, i) => {
      const t = ((a + ((b - a) * i) / n) / 50) * Math.PI - Math.PI / 2;
      const q = r + 1.5 * Math.sin(3 * t + 0.6) + 0.9 * Math.sin(7 * t + r / 9);
      return (q * Math.cos(t)).toFixed(1) + "," + (q * Math.sin(t)).toFixed(1);
    }).join("L")
  );
}

/** @param {Overview["segments"]} parts @param {(key:Key,show:boolean)=>void} pick */
function ring(parts, pick, blocked = false) {
  const base = svg("g", {}),
    fill = svg("g", { class: "score-grow" }),
    hatch = svg("g", { class: "score-hatch", opacity: 0.55, "stroke-dasharray": "3 4" }),
    hits = svg("g", { class: "score-hits", stroke: "transparent", "stroke-width": 58 });
  let at = 0;
  for (const key of order) {
    const { weight, points, count, solid, progress } = parts[key];
    const a = at + 0.65,
      b = at + weight - 0.65,
      stroke = `var(--${key})`;
    const end = (/** @type {number} */ n) => a + ((b - a) * n) / weight;
    if (points === null) {
      for (const r of [106, 148])
        base.append(
          svg("path", {
            d: arc(r, a, b),
            stroke: "var(--mid)",
            "stroke-width": 1.4,
            "stroke-dasharray": "2 5",
          }),
        );
      if (count)
        fill.append(
          svg("path", {
            d: arc(127, a, a + (b - a) * progress),
            stroke,
            pathLength: 1,
            "data-part": key,
          }),
        );
    } else {
      grain.forEach((r, j) => {
        base.append(svg("path", { d: arc(r, a, b), stroke: "var(--grain)" }));
        if (solid) {
          const path = svg("path", {
            d: arc(r, a, end(solid)),
            stroke,
            pathLength: 1,
            "data-part": key,
          });
          path.style.animationDelay = `${order.indexOf(key) * 130 + j * 35}ms`;
          fill.append(path);
        }
        if (solid < points)
          hatch.append(
            svg("path", {
              d: arc(r, end(solid), end(points)),
              stroke,
              "stroke-dashoffset": j * 2.4,
              "data-part": key,
            }),
          );
      });
    }
    hits.append(svg("path", { d: arc(127, a, b), click: () => pick(key, true) }));
    at += weight;
  }
  return svg(
    "svg",
    {
      viewBox: "-165 -165 330 330",
      fill: "none",
      "stroke-width": 4.6,
      role: "img",
      "aria-label": order.map((k) => named(k) + " " + sentence(k, parts[k], blocked)).join(". "),
    },
    base,
    fill,
    hatch,
    hits,
  );
}

/** @param {string} reason */
function advice(reason) {
  switch (reason) {
    case "silent":
      return "The computer hasn’t checked in for a day. Wake it and restart the memory service.";
    case "broken hold":
      return "A session went against a hold. Open the case in Activity to review it.";
    case "hurt":
      return "The memory has been shown to hurt. Switch it off in Settings and review the decisions.";
    case "capture":
    case "reading":
    case "telling":
      return `Memory ${reason} has been failing for over a day. Check the errors in Activity and restart the service.`;
    default:
      return "";
  }
}

/** @param {string} reason @param {boolean} partial @param {Score["range"]} range */
function subtitle(reason, partial, range) {
  switch (reason) {
    case "silent":
      return "Computer silent";
    case "hurt":
      return "Evidence of harm";
    case "broken hold":
      return "Broken hold";
    case "capture":
    case "reading":
    case "telling":
      return named(reason) + " failing";
    case "benefit unknown":
      return partial ? "Helps isn’t known yet" : "Benefit not yet shown";
    case "":
      return range ? `likely ${range.low} to ${range.high}` : "";
    default:
      return named(reason) + " below half";
  }
}

/** @type {Key | null} */
let active = null;

/** @param {Overview} answer @param {(row:Row)=>void} inspect */
export function scoreView(
  { score, segments: parts, scoreDecisions = {}, health, checks },
  inspect,
) {
  const blocked = !!checks && checks.agreement === undefined;
  const { value = null, band, range, limit, change } = score ?? {};
  const reason = limit?.reason ?? "",
    fix = advice(reason);
  const study = score?.comparison;
  const partial = score?.outOf === 60;
  const sub = value === null ? "too little to go on" : subtitle(reason, partial, range ?? null);
  const say =
    value === null
      ? "The memory needs more examples before it can give a score."
      : partial
        ? `${sentence("right", parts.right)}, but we don’t know yet whether the memory helps.`
        : study
          ? `The memory prevented an estimated ${Math.round(100 * (study.share ?? 0))}% of avoidable slips.`
          : `The memory helped in ${parts.helps.good} of ${parts.helps.count} comparisons.`;
  const delta =
    typeof change === "number"
      ? h(
          "b",
          { class: change > 0 ? "up" : "" },
          `${change > 0 ? "Up" : "Down"} ${Math.abs(change)} points in four weeks`,
        )
      : change;
  const rows = h("div", { class: "box" });
  /** @param {Key} key @param {boolean} show */
  function pick(key, show) {
    const target = rows.querySelector(`#part-${key}`);
    active = show || active !== key ? key : null;
    highlight();
    if (show && target instanceof HTMLElement) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({
        block: "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    }
  }
  function highlight() {
    for (const button of rows.querySelectorAll("button.score-part")) {
      const on = button.id === "part-" + active;
      button.setAttribute("aria-expanded", String(on));
      button.nextElementSibling?.toggleAttribute("hidden", !on);
    }
    for (const line of drawing.querySelectorAll("[data-part]"))
      line.setAttribute(
        "opacity",
        active && active !== line.getAttribute("data-part") ? ".25" : "1",
      );
  }
  const drawing = ring(parts, pick, blocked);
  if (!document.querySelector(".score")) drawing.classList.add("animate");
  for (const key of order) {
    const gated = blocked && key === "helps";
    const part = parts[key],
      { points, weight } = part,
      label = labels[key];
    const bar = h("u");
    bar.style.width = part.progress * 100 + "%";
    bar.style.backgroundColor = `var(--${key})`;
    const dot = h("i");
    dot.style.backgroundColor = `var(--${key})`;
    const cases = (score?.examples?.[key] ?? []).map(({ decision, good }) => {
      const row = decision && scoreDecisions[decision];
      return row
        ? h(
            "button",
            {
              class: "score-case",
              "data-key": `case-${key}-${decision}`,
              click: () => inspect(row),
            },
            h("span", { class: good ? "up" : "wrong" }, good ? "✓" : "×"),
            h(
              "span",
              {},
              quoted(row.sentence),
              " ",
              key === "helps" && study
                ? good
                  ? "Followed"
                  : "Missed"
                : good
                  ? label.yes
                  : label.no,
            ),
          )
        : null;
    });
    rows.append(
      h(
        "div",
        {},
        h(
          "button",
          {
            class: "score-part",
            id: "part-" + key,
            "data-key": "part-" + key,
            "aria-expanded": false,
            "aria-controls": "why-" + key,
            click: () => pick(key, false),
          },
          dot,
          h("b", {}, named(key)),
          h(
            "span",
            {},
            points === null ? null : Math.round(points),
            h(
              "span",
              { class: "mid" },
              gated ? null : points === null ? "not yet" : " of " + weight,
            ),
          ),
          h(
            "span",
            { class: "what mid" },
            key === "helps" && study && !blocked
              ? study.hardly
                ? "Hardly needed"
                : study.share === null
                  ? "Needs 40 told and 20 held back"
                  : `${Math.round(100 * study.share)}% of slips prevented`
              : sentence(key, part, blocked),
          ),
          h("span", { class: points === null ? "track wait" : "track" }, bar),
        ),
        h(
          "div",
          { id: "why-" + key, class: "score-open", hidden: true },
          h("p", {}, label.why),
          cases,
          h(
            "p",
            { class: "raise" },
            h("b", {}, "To raise it: "),
            key === "helps" && points === null
              ? gated
                ? "Answer the judge checks on Today."
                : "Keep working while comparisons accumulate."
              : label.raise,
          ),
        ),
      ),
    );
  }
  highlight();
  const heading = (/** @type {string} */ title, /** @type {string} */ hint) =>
    h("div", { class: "hd" }, h("h2", {}, title), h("span", { class: "small mid" }, hint));
  const line = score?.lines.at(-1);
  return [
    h(
      "section",
      { class: "score" },
      h(
        "div",
        { class: "donut" },
        drawing,
        h(
          "div",
          { class: "centre" },
          h("div", { class: value === null ? "number mid" : "number" }, value ?? "–"),
          h(
            "b",
            { class: fix ? "wrong" : "" },
            band ?? (partial ? "of 60 so far" : "No score yet"),
          ),
          h("span", { class: "small mid" }, sub),
        ),
      ),
      h("p", { class: "say" }, say),
      h(
        "p",
        { class: "change mid" },
        delta ??
          (partial
            ? study && !blocked
              ? null
              : sentence("helps", parts.helps, blocked)
            : value === null
              ? study
                ? "Right, Safe and Fresh each need 20 examples."
                : "Each part needs 20 examples."
              : null),
      ),
      fix &&
        h(
          "div",
          { class: "score-fix" },
          reason === "silent" &&
            health.last &&
            h("b", {}, `Last heard ${date(health.last)} at ${clock(health.last)}. `),
          fix,
          " ",
          h(
            "a",
            { href: reason === "hurt" ? "#settings" : "#activity?show=highlights" },
            reason === "hurt" ? "Open Settings" : "Open Activity",
          ),
        ),
      study &&
        h(
          "p",
          {},
          study.reason
            ? `Holding back stopped. ${study.reason}.`
            : !study.active
              ? `Both groups were told. ${study.weekly} judged moments a week over four weeks, including ${study.lowWeekly} safe to miss. ${study.balanced === null ? "Waiting for both groups." : study.balanced ? "The groups came out alike." : "The groups differed."}`
              : blocked
                ? "Judge not reliable yet"
                : study.hardly
                  ? "Hardly needed: sessions get this right anyway"
                  : `${study.told} told and ${study.held} held back in 26 weeks. Benefit ${study.benefit === "shown" ? "shown" : study.benefit === "hurt" ? "negative" : "not shown"}.`,
          (!study.active || !blocked) && study.T !== null && study.W !== null
            ? ` Followed in ${Math.round(100 * study.T)}% and ${Math.round(100 * study.W)}% respectively (${study.told} vs ${study.held}).`
            : "",
        ),
      study &&
        !study.active &&
        h(
          "details",
          {},
          h("summary", {}, "Holding back is off by default"),
          h(
            "p",
            {},
            "Turning it on with comparison/on can cost you rework if a session misses a reminder. Only decisions both readers say are safe to miss can wait. Restrictions, deadlines, your edits and decisions about permissions, deleting, publishing, releasing, money, keys, sign-in, privacy, security, legal matters or other people never wait. Tools always answer in full.",
          ),
        ),
      heading("What makes it up", "Tap to see why"),
      rows,
      line?.length && line[0]?.version === score?.version
        ? [
            heading("Over time", "One point a week"),
            trend(
              line.filter((p) => p.outOf === 100),
              score?.shownOn,
            ),
            trend(
              line.filter((p) => p.outOf === 60),
              undefined,
            ),
          ]
        : null,
      h(
        "details",
        {},
        h("summary", {}, "How the score works"),
        h(
          "p",
          {},
          "The parts add up to 100. Until Helps is known, the other three count out of 60. A dotted ring shows progress towards 20 cases.",
        ),
        h(
          "p",
          {},
          "The score stays at 59 or less until benefit is shown or if a part earns less than half. A fault, a broken hold or evidence of harm limits it to 39. Hatching shows points above the limit.",
        ),
        h(
          "p",
          {},
          "Changes smaller than 12 points in four weeks, or 4 out of 60, read “About the same”.",
        ),
      ),
    ),
  ];
}

/** @param {Point[]} points @param {string|undefined} shown */
function trend(points, shown) {
  const first = points[0],
    last = points.at(-1);
  if (!first || !last) return null;
  const start = Date.parse(first.week),
    span = Date.parse(last.week) - start;
  const x = (/** @type {string} */ day) =>
    span ? 82 + ((Date.parse(day) - start) / span) * 230 : 197;
  const scale = first.outOf;
  const y = (/** @type {number} */ n) => 8 + ((scale - n) * 156) / scale;
  const chart = svg("svg", {
    viewBox: "0 0 320 190",
    role: "img",
    "aria-label": "Weekly scores, listed in the table",
  });
  if (scale === 60) chart.append(svg("text", { x: 0, y: 20 }, "Out of 60"));
  else
    for (const [n, name] of /** @type {const} */ ([
      [80, "Strong"],
      [60, "Helping"],
      [40, "Unproven"],
      [0, "Needs care"],
    ])) {
      chart.append(
        svg("line", { x1: 82, x2: 320, y1: y(n), y2: y(n), stroke: "var(--line)" }),
        svg("text", { x: 0, y: y(n) - 10 }, name),
      );
    }
  const shownOn = shown ?? points.find((p) => p.shownOn)?.shownOn;
  const marker = shownOn && "Shown to help on " + dateOfDay(shownOn);
  const body = h("tbody");
  const table = h(
    "table",
    { class: "unseen" },
    h("caption", {}, "Weekly score", marker && ". " + marker),
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        ...["Week", "Score", "Likely range", "Benefit"].map((label) => h("th", {}, label)),
      ),
    ),
    body,
  );
  points.forEach(({ week, value, outOf, range }, i) => {
    const prev = points[i - 1],
      here = x(week);
    if (prev && prev.outOf === outOf && Date.parse(week) - Date.parse(prev.week) === 7 * 86400000) {
      const before = x(prev.week);
      if (range && prev.range)
        chart.append(
          svg("polygon", {
            points: `${before},${y(prev.range.high)} ${here},${y(range.high)} ${here},${y(range.low)} ${before},${y(prev.range.low)}`,
            fill: "var(--ink)",
            opacity: 0.08,
          }),
        );
      chart.append(
        svg("line", {
          x1: before,
          y1: y(prev.value),
          x2: here,
          y2: y(value),
          stroke: "var(--ink)",
          "stroke-width": 2,
        }),
      );
    }
    chart.append(svg("circle", { cx: here, cy: y(value), r: 2, fill: "var(--ink)" }));
    const milestone =
      shownOn && shownOn >= week && Date.parse(shownOn) - Date.parse(week) < 7 * 86400000;
    if (milestone)
      chart.append(
        svg("line", {
          x1: here,
          x2: here,
          y1: y(value) + 6,
          y2: 166,
          stroke: "var(--mid)",
          "stroke-dasharray": "2 3",
        }),
      );
    body.append(
      h(
        "tr",
        {},
        h("th", { scope: "row" }, week),
        h("td", {}, value, " of ", outOf),
        h("td", {}, range ? `${range.low} to ${range.high}` : "–"),
        h("td", {}, milestone ? shownOn : ""),
      ),
    );
  });
  chart.append(
    svg(
      "text",
      { x: span ? 82 : 197, y: 188, "text-anchor": span ? "start" : "middle" },
      dateOfDay(first.week),
    ),
  );
  if (span)
    chart.append(svg("text", { x: 320, y: 188, "text-anchor": "end" }, dateOfDay(last.week)));
  const cursor = svg("circle", {
    r: 5,
    cx: x(last.week),
    cy: y(last.value),
    fill: "var(--ink)",
    stroke: "var(--card)",
    "stroke-width": 2,
  });
  chart.append(cursor);
  const tip = h("div", { class: "score-tip", hidden: true });
  const put = (/** @type {PointerEvent} */ e) => {
    const box = chart.getBoundingClientRect();
    const at = ((e.clientX - box.left) * 320) / box.width;
    const point = points.reduce((best, p) =>
      Math.abs(x(p.week) - at) < Math.abs(x(best.week) - at) ? p : best,
    );
    cursor.setAttribute("cx", String(x(point.week)));
    cursor.setAttribute("cy", String(y(point.value)));
    tip.hidden = false;
    tip.textContent = `${dateOfDay(point.week)} · ${point.value} of ${point.outOf}`;
    tip.style.left = Math.min(72, Math.max(28, x(point.week) / 3.2)) + "%";
  };
  chart.addEventListener("pointerdown", put);
  chart.addEventListener("pointermove", put);
  chart.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cursor.setAttribute("cx", String(x(last.week)));
    cursor.setAttribute("cy", String(y(last.value)));
  });
  return h(
    "div",
    { class: "box score-history" },
    h("div", {}, chart, tip, marker && h("p", { class: "small mid" }, marker), table),
  );
}

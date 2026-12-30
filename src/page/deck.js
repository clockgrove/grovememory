/** @import {Overview, Waiting, Says} from "../page-data.ts" */
import { count, date, h, svg } from "./elements.js";
import { preview, quote } from "./markdown.js";
import { send, tap, taps, undo } from "./memory.js";

const reasons = /** @type {const} */ ([
  ["outdated", "It’s over"],
  ["only once", "Just once"],
  ["wrong", "Never said it"],
]);
/** @type {Waiting | undefined} */
let last;
/** @type {string | undefined} */
let returning;
/** @type {Set<string>} */
const answered = new Set();
let moveFocus = false;
/** @type {string | undefined} */
let lastCheck;
let savingCheck = false;
let checkFailure = "";

/** The saved row may have left the review before Undo in another view.
 * @param {string} id */
export function forgetAnswer(id) {
  answered.delete(id);
  if (last?.id === id) last = undefined;
}

export function focusCard() {
  if (!moveFocus) return false;
  const next = document.querySelector('[data-key="current-card"]');
  if (!next) return false;
  moveFocus = false;
  /** @type {HTMLElement} */ (next).focus({ preventScroll: true });
  return true;
}

/** @param {Waiting[]} review */
function waiting(review) {
  const rows = review.filter(
    (row) => !row.correction && !(taps.get(row.id)?.step === "saving" && !taps.get(row.id)?.why),
  );
  const index = rows.findIndex((row) => row.id === returning);
  if (index > 0) rows.unshift(...rows.splice(index, 1));
  return rows;
}
/** @param {Waiting[]} review */
export const waitingCount = (review) => waiting(review).length;

// Measure the laid-out heading alone. Supporting text can use whatever remains.
function fitDecision() {
  const title = document.getElementById("decision");
  const copy = title?.parentElement;
  if (!title || !copy) return;
  const room = copy.getBoundingClientRect().height;
  for (let size = 29; size >= 19; size--) {
    title.style.fontSize = size + "px";
    const height = title.getBoundingClientRect().height;
    if (height <= room || size === 19) {
      copy.style.setProperty(
        "--fade",
        height <= room ? Math.min(24, room - height) + "px" : "24px",
      );
      break;
    }
  }
}

const sizes = new ResizeObserver(fitDecision);
document.fonts?.addEventListener("loadingdone", fitDecision);

export function watchCard() {
  sizes.disconnect();
  const copy = document.querySelector(".card .copy");
  if (copy) sizes.observe(copy);
}

/** @param {Waiting} row */
function why(row) {
  if (row.askFirst) return "Sessions are holding back until you confirm this.";
  if (row.doubt) return `The readers couldn’t tell ${row.doubt}.`;
  return "Drawn at random to see how often the memory is right.";
}

/** @param {Waiting} row */
function exchange(row) {
  const sheet = /** @type {HTMLDialogElement} */ (
    h(
      "dialog",
      { "aria-label": "Full decision" },
      h("button", { class: "btn", click: () => sheet.close() }, "Close"),
      h("h2", {}, preview(row.sentence)),
      h("div", { class: "small mid" }, why(row)),
      h("div", { class: "owner" }, quote(row.words)),
      row.answering &&
        h(
          "div",
          { class: "context" },
          h("span", { class: "small mid" }, "You were answering"),
          quote(row.answering),
        ),
    )
  );
  return sheet;
}

/** @param {number} i */
function ring(i) {
  const points = Array.from({ length: 120 }, (_, step) => {
    const t = (step * Math.PI) / 60;
    const r = 9 + 8 * i + 0.55 * i * Math.sin(2 * t + 0.6) + 0.9 * Math.sin(3 * t + 0.5 * i);
    return [1.06 * r * Math.cos(t), 0.96 * r * Math.sin(t)].map((n) => n.toFixed(2)).join(",");
  });
  const path = svg("path", {
    d: "M" + points.join(" ") + "Z",
    pathLength: 1,
    stroke: i < 4 ? "var(--line)" : "var(--ok)",
  });
  if (i >= 4) path.style.animationDelay = (i - 4) * 300 + "ms";
  return path;
}

/** @param {Overview["today"]} today */
function caughtUp(today) {
  const { messages, reminders } = today ?? {};
  const rings = 4 + Math.min(answered.size, 8);
  return h(
    "div",
    { class: "caught" },
    svg(
      "svg",
      { viewBox: "-75 -75 150 150", width: 150, height: 150, fill: "none", "aria-hidden": "true" },
      svg(
        "g",
        { transform: `scale(${65 / (9 + 8 * (rings - 1))})` },
        Array.from({ length: rings }, (_, i) => ring(i)),
      ),
    ),
    h("h2", { tabindex: -1, "data-key": "current-card" }, "All caught up."),
    messages !== undefined &&
      reminders !== undefined &&
      h(
        "p",
        { class: "mid" },
        `Today the memory read ${count(messages)} message${messages === 1 ? "" : "s"} and gave ${count(reminders)} reminder${reminders === 1 ? "" : "s"}.`,
      ),
  );
}

/**
 * @param {Overview} answer
 * @param {{draw:()=>void, checked:()=>Promise<void>, settle:(id:string,correction:Waiting["correction"])=>Promise<void>, fix:(row:Waiting)=>void, aboutOf:(about:Waiting["about"])=>string}} view
 */
export function deck(answer, { draw, checked, settle, aboutOf, fix }) {
  const check = answer.checks?.cards[0];
  /** @param {string} id @param {string} [choice] */
  async function respond(id, choice) {
    if (savingCheck) return;
    savingCheck = true;
    checkFailure = "";
    draw();
    try {
      await send(choice ? "check" : "uncheck", choice ? { id, choice } : { id });
      lastCheck = choice ? id : undefined;
      last = undefined;
      moveFocus = true;
      await checked();
    } catch {
      checkFailure = choice ? "Not saved. Please try again." : "Not undone. Please try again.";
    } finally {
      savingCheck = false;
      draw();
    }
  }
  const rows = waiting(answer.review);
  const row = rows[0];
  const previous = last;
  const pending = previous && taps.get(previous.id);
  const busy = Boolean(pending && !pending.why);
  /** @param {Waiting} target @param {Says} says */
  async function save(target, says) {
    if (taps.has(target.id) && !taps.get(target.id)?.why) return;
    lastCheck = undefined;
    checkFailure = "";
    last = target;
    returning = undefined;
    moveFocus = true;
    const saved = await tap(target.id, { says, sampled: target.sampled }, draw);
    if (saved) {
      target.correction = saved;
      answered.add(target.id);
      await settle(target.id, saved);
    } else {
      returning = target.id;
      if (last === target) last = undefined;
      moveFocus = true;
      draw();
    }
  }
  /** Retract before replacing so Undo can never uncover the earlier reason.
   * @param {Waiting} target @param {Says} [replacement] */
  async function takeBack(target, replacement) {
    const saved = target.correction;
    if (!saved || !(await undo(target.id, saved, draw))) return;
    delete target.correction;
    returning = target.id;
    moveFocus = true;
    if (!answer.review.some((one) => one.id === target.id)) answer.review.unshift(target);
    const settled = settle(target.id, undefined);
    if (replacement) await save(target, replacement);
    await settled;
  }
  const failure =
    row && taps.get(row.id)?.why && h("span", { role: "alert" }, "Not saved. Please try again.");
  const receipt = previous && (previous.correction || pending);
  const controls =
    (failure || receipt) &&
    h(
      "div",
      { class: "after" },
      h(
        "div",
        { class: "receipt", role: "status" },
        h(
          "div",
          { class: failure && receipt ? "both-statuses" : undefined },
          failure,
          receipt &&
            h(
              "div",
              {},
              failure && "Previous card: ",
              pending
                ? pending.why
                  ? "Not undone"
                  : pending.step === "undoing"
                    ? "Undoing…"
                    : "Saving…"
                : "Saved",
            ),
        ),
        previous &&
          receipt &&
          h(
            "button",
            {
              class: "btn",
              "data-key": "undo",
              disabled: busy,
              click: () => void takeBack(previous),
            },
            "Undo",
          ),
      ),
      previous &&
        receipt &&
        (previous.correction?.says ?? pending?.says) !== "still true" &&
        h(
          "div",
          {
            class: "reasons",
            role: "group",
            "aria-label": "Why is the previous decision no longer true?",
          },
          reasons.map(([value, label]) => {
            const chosen = value === (previous.correction?.says ?? pending?.says);
            return h(
              "button",
              {
                class: "btn",
                "aria-pressed": chosen,
                "data-key": value,
                disabled: busy,
                click: () => !chosen && void takeBack(previous, value),
              },
              label,
            );
          }),
        ),
    );
  const container = h("section", { class: "review", "aria-label": "Review" });
  if (check) {
    const label = h("span", { class: "stamp", "aria-hidden": "true" });
    const card = h(
      "article",
      {
        class: "card check",
        tabindex: -1,
        "data-key": "current-card",
        "aria-labelledby": "question",
      },
      h("h2", { id: "question" }, "Did it go by what you decided?"),
      h(
        "div",
        { class: "moment", tabindex: 0 },
        h("strong", {}, "You decided"),
        h("p", {}, check.decision),
        h("strong", {}, "The session did"),
        h("p", {}, check.work),
      ),
      label,
      h(
        "button",
        { class: "link", disabled: savingCheck, click: () => respond(check.id, "skip") },
        "Skip",
      ),
    );
    const stack = h("div", { class: "stack" }, card);
    swipe(stack, card, label, (right) => void respond(check.id, right ? "yes" : "no"));
    container.append(
      stack,
      h(
        "div",
        { class: "answers" },
        h(
          "button",
          {
            class: "btn",
            "data-key": "left",
            disabled: savingCheck,
            click: () => respond(check.id, "no"),
          },
          "No",
        ),
        h(
          "button",
          { class: "btn", disabled: savingCheck, click: () => respond(check.id, "immaterial") },
          "Didn't matter",
        ),
        h(
          "button",
          {
            class: "btn primary",
            "data-key": "right",
            disabled: savingCheck,
            click: () => respond(check.id, "yes"),
          },
          "Yes",
        ),
      ),
    );
  } else if (!row) {
    container.append(
      busy || [...taps.values()].some((tap) => tap.step === "saving" && !tap.why)
        ? h("h2", { tabindex: -1, "data-key": "current-card" }, "Saving…")
        : caughtUp(answer.today),
    );
  } else {
    /** @param {boolean} right */
    const answerCard = (right) => {
      if (!row.correction) void save(row, right ? "still true" : "outdated");
    };
    const label = h("span", { class: "stamp", "aria-hidden": "true" });
    function openExchange() {
      if (!row) return;
      const sheet = exchange(row);
      container.append(sheet);
      sheet.addEventListener("close", () => sheet.remove(), { once: true });
      sheet.showModal();
    }
    const card = h(
      "article",
      {
        class: "card",
        tabindex: -1,
        "data-key": "current-card",
        "aria-labelledby": "decision",
        "aria-describedby": "why",
      },
      h(
        "div",
        { id: "why", class: "small mid" },
        row.askFirst
          ? "Sessions are waiting on this"
          : row.doubt
            ? "Readers were unsure"
            : "Spot check",
      ),
      h(
        "div",
        { class: "copy" },
        h("h2", { id: "decision" }, preview(row.sentence)),
        h("div", { class: "owner", inert: "" }, quote(row.words)),
        row.answering &&
          h(
            "div",
            { class: "context", inert: "" },
            h("span", { class: "small mid" }, "You were answering"),
            h("div", { class: "excerpt" }, quote(row.answering)),
          ),
      ),
      label,
      h(
        "div",
        { class: "origin" },
        h("span", { class: "small mid" }, aboutOf(row.about), " · ", date(row.saidAt)),
        h("button", { class: "link fix", click: () => fix(row) }, "Edit"),
      ),
      h("button", {
        class: "answering",
        "aria-label": "Read full decision",
        "aria-haspopup": "dialog",
        "data-key": "answering",
        click: openExchange,
      }),
    );
    const stack = h(
      "div",
      { class: "stack" },
      rows.length > 2 && h("div", { class: "back far" }),
      rows.length > 1 && h("div", { class: "back" }),
      card,
    );
    swipe(stack, card, label, answerCard);
    const actions = h(
      "div",
      { class: "answers" },
      h(
        "button",
        { class: "btn", "data-key": "left", click: () => answerCard(false) },
        "Not any more",
      ),
      h(
        "button",
        {
          class: "btn primary",
          "data-key": "right",
          click: () => answerCard(true),
        },
        "Still true",
      ),
    );
    container.append(stack, actions);
  }
  const saved = lastCheck;
  if (savingCheck || checkFailure || saved)
    container.append(
      h(
        "div",
        { class: "after" },
        h(
          "div",
          { class: "receipt", role: "status" },
          h("span", {}, checkFailure || (savingCheck ? "Saving…" : "Saved")),
          saved &&
            h(
              "button",
              {
                class: "btn",
                "data-key": "undo",
                disabled: savingCheck,
                click: () => respond(saved),
              },
              "Undo",
            ),
        ),
      ),
    );
  else if (controls) container.append(controls);
  return container;
}

// Programmatic focus after a touch swipe can still match :focus-visible.
addEventListener("pointerdown", () => document.documentElement.classList.add("pointer"), true);
addEventListener("keydown", (/** @type {KeyboardEvent} */ event) => {
  document.documentElement.classList.remove("pointer");
  if (
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    document.querySelector("dialog[open]")
  )
    return;
  const key = event.key === "ArrowLeft" ? "left" : event.key === "ArrowRight" ? "right" : undefined;
  if (key)
    /** @type {HTMLButtonElement|null} */ (
      document.querySelector(`.answers [data-key="${key}"]`)
    )?.click();
});

/** @param {HTMLElement} stack @param {HTMLElement} card @param {HTMLElement} label
 * @param {(right:boolean)=>void} answer
 * @param {"left"|"right"|"none"} [direction] Only a row restricts the direction. */
export function swipe(stack, card, label, answer, direction) {
  /** @type {PointerEvent | undefined} */
  let start;
  // A short drag can still generate a click after pointer capture.
  let moved = false;
  card.addEventListener(
    "click",
    (event) => {
      if (moved && event.detail) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  let horizontal = false;
  let distance = 0;
  const threshold = 80;
  card.addEventListener("pointerdown", (event) => {
    moved = false;
    horizontal = false;
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      event.clientX < 24 ||
      document.querySelector("dialog[open]")
    )
      return;
    start = event;
    distance = 0;
  });
  card.addEventListener("pointermove", (event) => {
    if (event.pointerId !== start?.pointerId) return;
    const x = event.clientX - start.clientX;
    const y = event.clientY - start.clientY;
    if (!horizontal) {
      if (Math.max(Math.abs(x), Math.abs(y)) < 6) return;
      moved = true;
      if (Math.abs(y) >= Math.abs(x)) {
        start = undefined;
        return;
      }
      horizontal = true;
      card.setPointerCapture(event.pointerId);
      stack.classList.add("dragging");
    }
    const allowed = !direction || direction === (x > 0 ? "right" : "left");
    distance = allowed ? x : 0;
    if (direction) {
      stack.classList.toggle("ready", Math.abs(distance) >= threshold);
      label.textContent = !allowed ? "" : x > 0 ? "It holds again" : "It's over";
    }
    stack.style.setProperty("--x", String(distance));
    stack.style.setProperty("--lift", String(Math.min(1, Math.abs(x) / threshold)));
    stack.classList.toggle("right", x > 0);
    stack.style.setProperty("--tint", x > 0 ? "var(--ok)" : "var(--bad)");
    if (!direction)
      label.textContent = card.classList.contains("check")
        ? x > 0
          ? "Yes"
          : "No"
        : x > 0
          ? "Still true"
          : "Not any more";
  });
  /** @param {PointerEvent} event */
  function end(event) {
    if (event.pointerId !== start?.pointerId) return;
    start = undefined;
    stack.classList.remove("dragging", "ready");
    stack.style.setProperty("--x", "0");
    stack.style.setProperty("--lift", "0");
    if (event.type === "pointerup" && Math.abs(distance) >= threshold) answer(distance > 0);
  }
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
  // Implicit touch capture moves from the child under the finger to the card.
  card.addEventListener("lostpointercapture", (event) => {
    if (event.target === card) end(event);
  });
}

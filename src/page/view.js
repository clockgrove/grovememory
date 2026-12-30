/**
 * Draws the owner’s page with the view named after the `#` in the address so that
 * the phone's back button works. `memory.js` has the data and the taps, `style.css` the look.
 *
 * Everything drawn goes through `h`, which makes nodes and never reads markup, so that text from the
 * record is only ever text.
 */
/**
 * @import { Activity, DecisionDetail, Decisions, Happening, Health, Overview, Row, Seen, Settings, Waiting } from "../page-data.ts"
 * @import { Tap } from "./memory.js"
 * @import { Child } from "./elements.js"
 */
import { watchCard, deck, swipe, waitingCount, focusCard, forgetAnswer } from "./deck.js";
import { feed } from "./activity.js";
import { scoreView } from "./score.js";
import { chart } from "./chart.js";
import {
  ago,
  clock,
  count,
  date,
  dollars,
  moment,
  h,
  named,
  quoted,
  setTimeZone,
  since,
  svg,
} from "./elements.js";
import { preview, quote } from "./markdown.js";
import {
  changeSession,
  opened,
  NoAnswer,
  read,
  retract,
  send,
  tap,
  taps,
  turn,
  undo,
} from "./memory.js";

/** The page's words. Nothing else says anything. */
const VIEWS = {
  today: "Today",
  decisions: "Decisions",
  score: "Score",
  activity: "Activity",
  settings: "Settings",
};
const FILTERS = {
  repeated: "Repeated decisions",
  expired: "Expired or never decided",
  ignored: "Reminders ignored",
  crossed: "Wrong session",
  used: "Citations",
};
const TAPS = /** @type {const} */ ([
  ["still true", "It holds again", "In force"],
  ["outdated", "It's over", "Ended"],
  ["only once", "Just once", "Just once"],
  ["wrong", "Never said it", "Withdrawn"],
]);
const STATES = {
  ...{ holds: "In force", leaning: "Leaning", once: "Once", again: "Said again", stale: "Stale" },
  ...{ replaced: "Replaced", ended: "Ended", happened: "Done", unsure: "Unsure" },
  withdrawn: "Rejected",
};
const LASTS = { standing: "Until changed", until: "Until", once: "Once", leaning: "Leaning" };
const HEALTH = /** @type {const} */ ({
  running: ["ok", "Running"],
  behind: ["warn", "Behind"],
  silent: ["bad", "Not syncing"],
  empty: ["", "No data"],
});
const HAD = { given: "already told", "said there": "said there before", no: "never told" };
const NO_ANSWER = { offline: "Offline", "signed out": "Signed out", failed: "Server error" };
const LEVELS = { all: "All", issues: "Issues", errors: "Errors" };
const AT_ONCE = 50;

/** @param {string} id */
const at = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

// What is shown

/** The view and its choices, as the address has them. */
function place() {
  const [name = "", asked = ""] = location.hash.slice(1).split("?");
  const view = /** @type {keyof typeof VIEWS} */ (Object.hasOwn(VIEWS, name) ? name : "today");
  return { view, asked: new URLSearchParams(asked) };
}
/** @param {string} view @param {Record<string, string>} [asked] */
const address = (view, asked = {}) => {
  const words = new URLSearchParams(asked).toString();
  return `#${view}${words && `?${words}`}`;
};
/** Changes a choice in the address, without a step for the back button. @param {Record<string, string>} change */
function choose(change) {
  const { view, asked } = place();
  const next = { ...Object.fromEntries(asked), ...change };
  history.replaceState(null, "", address(view, next));
  // Decisions already has every project. A second draw from a read can
  // replace a search result just as the owner scrolls to it.
  if (view === "decisions" && !trouble) {
    most = AT_ONCE;
    draw();
  } else arrive();
}

/** The last answer for each route, so a view that was open before is there at once. @type {Map<string, any>} */
const answers = new Map();
/** @type {Waiting[] | undefined} */
let review;
/** Why the last read gave nothing, and since when what is shown is old. @type {NoAnswer["why"] | undefined} */
let trouble;
/** Which rows are open, by view and id. @type {Set<string>} */
const open = new Set();
/** @type {Map<string, DecisionDetail | NoAnswer | undefined>} */
const details = new Map();
let search = "";
let most = AT_ONCE;
/** How the switch stands with the server. @type {"" | "saving" | "failed"} */
let turning = "";
/** @type {Map<string, {saving: boolean, on: boolean}>} */
const changing = new Map();
/** @type {ReturnType<typeof setTimeout> | undefined} */
let confirmation;
let loadingMore = false;

/** The route a place reads. @returns {[string, Record<string, string>]} */
function route() {
  const { view, asked } = place();
  if (view === "today" || view === "score")
    return ["overview", { range: asked.get("range") ?? "7d" }];
  if (view === "activity") {
    if (!asked.has("show") && !asked.has("range")) {
      const only = asked.get("only");
      return ["feed", only ? { only } : {}];
    }
    if (asked.get("show") === "highlights") return [view, { range: "7d", show: "highlights" }];
    const show = asked.get("show") ?? "all";
    return [view, { range: asked.get("range") ?? "30d", show }];
  }
  return [view, {}];
}
const diagnostics = "#activity?show=highlights";
const keyOf = () => JSON.stringify(route());

/** How many corrections were saved or undone in this visit. */
let saves = 0;

/** Reads what the view shows, and draws it over what was there. */
async function refresh() {
  const key = keyOf();
  const [name, asked] = route();
  const before = saves;
  try {
    const [next, overview] = await Promise.all([
      read(name, asked),
      name === "overview" || name === "decisions" || name === "feed"
        ? undefined
        : read("overview", { range: asked.range ?? "7d" }),
    ]);
    // It may have been read before a tap was saved, and would show it as not made.
    if (before !== saves) return void refresh();
    if (key === keyOf()) review = (overview ?? next).review;
    if (name === "activity") next.summary = overview;
    if (name === "feed" && key === keyOf()) void previews(next.entries);
    answers.set(key, next);
    if (name === "settings") {
      for (const { id, on } of next.sessions) {
        const change = changing.get(id);
        if (change && !change.saving && change.on === on) changing.delete(id);
      }
    }
    // One whose answer was lost turns out to be saved.
    for (const { id, correction } of rowsOf(next))
      if (
        correction &&
        taps.get(id)?.why &&
        correction.id === taps.get(id)?.id &&
        taps.get(id)?.step === "saving"
      )
        taps.delete(id);
    trouble = undefined;
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
    trouble = error.why;
  }
  if (key === keyOf()) draw();
}

/** Every decision in an answer. @param {any} answer @returns {Row[]} */
const rowsOf = ({ rows = [], review = [], decisions = {}, scoreDecisions = {}, activity }) => [
  ...rows.filter((/** @type {object} */ row) => "sentence" in row),
  ...review,
  ...Object.values(decisions),
  ...Object.values(scoreDecisions),
  ...(activity ? Object.values(activity.decisions) : []),
];

/** Another view or choice is opened. */
function arrive() {
  most = AT_ONCE;
  open.clear();
  details.clear();
  draw();
  void refresh();
}

// Drawing

let pressing = false;
let isWaiting = false;
/** What has the focus, or had it when it was last there. @type {string | undefined} */
let focused;
/** Draws the page. While a finger is down it waits, or its tap would be lost. */
function draw() {
  if (pressing) {
    isWaiting = true;
    return;
  }
  if (overlay) {
    overlay.render();
    return;
  }
  const sheet = document.querySelector("dialog[open]");
  if (sheet) {
    sheet.addEventListener("close", draw, { once: true });
    return;
  }
  const { view } = place();
  const answer = answers.get(keyOf());
  clearTimeout(confirmation);
  if (
    view === "settings" &&
    !trouble &&
    !answer?.madeUp &&
    answer?.sessions.some((/** @type {Settings["sessions"][number]} */ one) => one.pending)
  ) {
    confirmation = setTimeout(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 5000);
  }
  if (answer?.timeZone) setTimeZone(answer.timeZone);
  focused = document.activeElement?.getAttribute("data-key") ?? focused;
  drawFrame(view, answer);
  const main = at("view");
  main.replaceChildren(...drawView(view, answer).filter((node) => node instanceof Node));
  watchCard();
  if (view === "today" && focusCard()) return;
  if (focused && document.activeElement === document.body)
    /** @type {HTMLElement | null} */ (
      document.querySelector(`[data-key="${CSS.escape(focused)}"]`)
    )?.focus({ preventScroll: true });
}

/** @param {string} view @param {{ on: boolean, health: Health, madeUp: boolean } | undefined} answer */
function drawFrame(view, answer) {
  const [level, words] = trouble
    ? ["bad", NO_ANSWER[trouble]]
    : !answer
      ? ["", "Loading"]
      : answer.on
        ? HEALTH[answer.health.state]
        : ["", "Off"];
  const env = at("env");
  // The same words again would be read out again.
  if (env.textContent !== words) env.replaceChildren(h("i", { class: `dot ${level}` }), words);
  const icons = {
    today: "M7 3h10a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 21h10",
    decisions: "m3 6 2 2 4-5M12 6h9M3 13l2 2 4-5M12 13h9M4 20h2m6 0h9",
    score: "M12 3a9 9 0 1 0 9 9M12 7.5a4.5 4.5 0 1 0 4.5 4.5M16 3.9A9 9 0 0 1 20.1 8",
    activity: "M2 12h5l3-9 4 18 3-9h5",
    settings:
      "M3 7h4m6 0h8M3 17h8m6 0h4M7 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M11 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  };

  const waiting = review && waitingCount(review);
  at("tabs").replaceChildren(
    ...Object.entries(VIEWS).map(([name, words]) =>
      h(
        "a",
        { href: address(name), "aria-current": name === view && "page", "data-key": `tab-${name}` },
        h(
          "span",
          { class: "icon" },
          svg(
            "svg",
            { viewBox: "0 0 24 24", "aria-hidden": "true" },
            svg("path", { d: icons[/** @type {keyof typeof icons} */ (name)] }),
          ),
          name === "today" &&
            Boolean(waiting) &&
            h("b", { "aria-label": `${waiting} waiting` }, waiting),
        ),
        words,
      ),
    ),
  );
  const title = VIEWS[place().view];
  const fullLog = route()[0] === "activity" && route()[1].show !== "highlights";
  at("title").replaceChildren(fullLog ? h("a", { href: diagnostics }, title) : title);
  document.title = `${title} – GroveMemory`;
  at("foot").hidden = !answer?.madeUp;
  at("foot").textContent = answer?.madeUp ? "Sample data" : "";
}

/** @param {keyof typeof VIEWS} view @param {any} answer @returns {Child[]} */
function drawView(view, answer) {
  if (!answer) return [trouble ? noAnswer(trouble) : h("div", { class: "empty" }, "Loading")];
  const drawn =
    view === "score"
      ? scoreView(answer, inspect)
      : { today, decisions, activity: activityViews, settings }[view](answer);
  return trouble ? [...drawn, asOf(answer.at)] : drawn;
}

/** @param {NoAnswer["why"]} why */
const noAnswer = (why) =>
  h("div", { class: "empty" }, NO_ANSWER[why], why === "signed out" ? signIn() : again());
const again = () =>
  h("button", { class: "btn", "data-key": "again", click: () => void refresh() }, "Try again");
const signIn = () => h("button", { class: "btn", click: () => location.reload() }, "Sign in");
/** What is shown is old. It lies over the page, so that nothing moves. @param {string} time */
const asOf = (time) =>
  h(
    "div",
    { class: "old" },
    `As of ${date(time)}, ${clock(time)}`,
    trouble === "signed out" ? signIn() : again(),
  );

/**
 * A choice of one.
 * @param {string} name
 * @param {Record<string, Child | Child[]>} words
 * @param {string} chosen
 * @param {(key: string) => void} pick
 */
const seg = (name, words, chosen, pick) =>
  h(
    "div",
    { class: "seg", role: "group", "aria-label": name },
    Object.entries(words).map(([key, label]) => {
      const has = { "aria-pressed": key === chosen, "data-key": `${name}-${key}` };
      return h(
        "button",
        { ...has, click: () => pick(key) },
        .../** @type {Child[]} */ ([label].flat()),
      );
    }),
  );
/** @param {string} words */
const empty = (words, picture = "") =>
  h(
    "div",
    { class: "empty" },
    picture && h("img", { src: `/page/${picture}.webp`, alt: "", width: 88, height: 88 }),
    words,
  );
/** @param {Child[]} title @param {Child[]} beside */
const heading = (title, ...beside) => h("div", { class: "hd" }, h("h2", {}, ...title), ...beside);

/** @param {Overview} answer @returns {Child[]} */
function today(answer) {
  const expanded = new Set(
    [...document.querySelectorAll(".outage[open]")].map((node) => node.getAttribute("data-outage")),
  );
  return [
    ...answer.ongoing.map((one) =>
      h(
        "details",
        { class: "outage", "data-outage": one.id, open: expanded.has(one.id) },
        h("summary", {}, "Still happening · ", happened(one)),
        h("div", {}, date(one.at), " · ", clock(one.at), " · ", one.failure?.advice),
      ),
    ),
    deck(answer, {
      draw,
      settle,
      aboutOf,
      fix: edit,
      checked: () => {
        saves++;
        return refresh();
      },
    }),
    answer.checks?.agreement !== undefined &&
      h(
        "div",
        { class: "small mid agreement" },
        "Judge agreement · ",
        answer.checks.agreement + "%",
      ),
  ];
}

/** @param {Overview} answer */
function week({ measures: { repeated }, before, trend }) {
  const rate = (/** @type {{ count: number, of: number }} */ measure) =>
    ((measure.count / measure.of) * 100).toFixed(1);
  const comparison =
    before && before.of > 0 ? `, compared with ${rate(before)} before you had the memory` : "";
  const now = repeated.of >= 100 ? rate(repeated) : undefined;
  const sentence = now
    ? `In the last 7 days, you repeated a decision ${now} ${now === "1.0" ? "time" : "times"} per 100 messages${comparison}.`
    : "Too few messages in the last 7 days to say how often you repeated a decision.";
  const lead = h("span", { class: "weekly" }, sentence);
  if (trend.filter(({ of }) => of > 0).length < 2) return h("p", {}, lead);
  return h(
    "details",
    { class: "trend", open: !!document.querySelector(".trend[open]") },
    h("summary", {}, lead, h("span", { class: "link" }, "Daily trend")),
    chart(trend),
  );
}

/** @param {Health} health @param {number} errors @param {string} range @returns {Child[]} */
const healthLine = ({ state, last, waiting }, errors, range) => [
  last && since(last, (ago) => `Synced ${ago} ago`),
  state !== "running" &&
    waiting?.oldest &&
    since(waiting.oldest, (ago) => `${count(waiting.count)} waiting, ${ago}`),
  errors > 0 &&
    h(
      "a",
      { class: "errors", href: address("activity", { show: "errors", range }) },
      dot("bad"),
      ` ${count(errors)} ${errors === 1 ? "error" : "errors"}`,
    ),
];
/** @param {string} level */
const dot = (level) => h("i", { class: `dot ${level}` });

/** Id of the last swiped decision. @type {string | undefined} */
let receipt;

const PARTS = { force: "In force", once: "Once or idea", over: "Over", all: "All" };
/** @param {Row} row */
function partOf({ listed, state }) {
  if (listed) return "force";
  return state === "once" || state === "leaning" || state === "unsure" ? "once" : "over";
}

/** @param {Row} row @param {string} project */
function inProject({ about }, project) {
  if (project === "any") return true;
  if (project === "everywhere") return about === "everywhere";
  return Array.isArray(about) && about.includes(project.slice(8));
}

/** @param {Row} row */
function matches({ sentence, words, about, id }) {
  return [sentence, words, aboutOf(about), id]
    .join("\n")
    .toLowerCase()
    .includes(search.trim().toLowerCase());
}

function choices() {
  const { asked } = place();
  const requested = asked.get("list") ?? "force";
  const legacy = requested.startsWith("project-");
  const list = legacy
    ? "all"
    : requested === "ended"
      ? "over"
      : Object.hasOwn(PARTS, requested)
        ? requested
        : "force";
  const scope = asked.get("project") ?? (legacy ? requested : "any");
  const project = scope === "everywhere" || scope.startsWith("project-") ? scope : "any";
  return { list, project };
}

/** @param {Row[]} rows @param {string} project @param {string} list */
function picker(rows, project, list) {
  /** @type {Map<string, number>} */
  const totals = new Map();
  if (project.startsWith("project-")) totals.set(project.slice(8), 0);
  let everywhere = 0;
  for (const { about } of rows) {
    if (about === "everywhere") everywhere++;
    if (Array.isArray(about))
      for (const name of new Set(about)) totals.set(name, (totals.get(name) ?? 0) + 1);
  }
  const projects = [...totals].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const options = [
    { value: "any", name: "Any project", size: rows.length },
    { value: "everywhere", name: "Everywhere", size: everywhere },
    ...projects.map(([name, size]) => ({ value: "project-" + name, name, size })),
  ];
  return h(
    "div",
    { class: "project-picker" },
    h(
      "select",
      {
        "aria-label": "Filter by project",
        "data-key": "project",
        change: (/** @type {Event} */ event) =>
          choose({ list, project: /** @type {HTMLSelectElement} */ (event.target).value }),
      },
      options.map(({ value, name, size }) =>
        h("option", { value, selected: value === project }, name, " (", count(size), ")"),
      ),
    ),
    h("span", { "aria-hidden": true }, options.find((one) => one.value === project)?.name),
  );
}

/** @param {Decisions} answer @returns {Child[]} */
function decisions({ rows }) {
  const permissions = place().asked.get("permissions") === "yes";
  const { list, project } = choices();
  const projects = [
    ...new Set(rows.flatMap(({ about }) => (Array.isArray(about) ? about : []))),
  ].sort();
  const controls = h("div");
  const box = h("div", { class: "box" });
  const fillBox = () => {
    const results = rows.filter((row) => (!permissions || row.permission) && matches(row));
    const scoped = results.filter((row) => inProject(row, project));
    /** @param {Row} row */
    const inList = (row) => list === "all" || partOf(row) === list;
    const found = scoped.filter(inList);
    const counts = { force: 0, once: 0, over: 0, all: scoped.length };
    for (const row of scoped) counts[partOf(row)]++;
    const labels = Object.fromEntries(
      Object.entries(PARTS).map(([key, name]) => [
        key,
        [
          h("strong", {}, count(counts[/** @type {keyof typeof counts} */ (key)])),
          h("span", {}, name),
        ],
      ]),
    );
    controls.replaceChildren(
      seg("List", labels, list, (list) => choose({ list, project })),
      picker(results.filter(inList), project, list),
    );
    box.replaceChildren(...found.slice(0, most).map((row) => entry(row, "list")));
    if (found.length > most) box.append(moreButton(() => ((most += AT_ONCE), draw())));
    if (!found.length) {
      const elsewhere = search.trim() ? results.length : 0;
      const message = empty(
        elsewhere ? "Matches elsewhere" : search.trim() ? "No matches" : "None",
        "squirrel",
      );
      if (elsewhere)
        message.append(
          h(
            "button",
            { class: "btn", click: () => choose({ list: "all", project: "any" }) },
            `Show ${count(elsewhere)} elsewhere`,
          ),
        );
      box.append(message);
    }
  };
  fillBox();
  const input = h("input", {
    ...{ type: "search", placeholder: "Search", "aria-label": "Search decisions" },
    ...{ "data-key": "search", autocomplete: "off", enterkeyhint: "search" },
    input: (/** @type {Event} */ event) => {
      search = /** @type {HTMLInputElement} */ (event.target).value;
      most = AT_ONCE;
      fillBox();
    },
  });
  /** @type {HTMLInputElement} */ (input).value = search;
  const latest = rows.find((one) => one.id === receipt);
  return [
    h(
      "div",
      { class: "top" },
      input,
      h("button", { class: "btn primary", click: () => edit(undefined, projects) }, "Add"),
    ),
    (permissions || rows.some((row) => row.permission)) &&
      h(
        "button",
        {
          class: "btn chip",
          "aria-pressed": permissions,
          click: () => choose({ permissions: permissions ? "no" : "yes" }),
        },
        "Permissions",
      ),
    controls,
    box,
    latest && h("div", { class: "saved-row", role: "status" }, feedback(latest)),
  ];
}

/** The extra history entry leaves the list, including its scroll position, in place.
 * @type {{sheet:HTMLDialogElement, render:()=>void} | undefined} */
let overlay;
function dismiss() {
  if (!overlay) return;
  const { sheet } = overlay;
  overlay = undefined;
  sheet.close();
  sheet.remove();
  draw();
}
addEventListener("popstate", dismiss);

/** @param {string} name @param {()=>Child[]} content */
function show(name, content) {
  if (!overlay) history.pushState({ sheet: true }, "", location.href);
  const sheet =
    overlay?.sheet ??
    /** @type {HTMLDialogElement} */ (
      h("dialog", {
        class: "decision-sheet",
        cancel: (/** @type {Event} */ event) => {
          event.preventDefault();
          history.back();
        },
      })
    );
  sheet.setAttribute("aria-label", name);
  const render = () => {
    const nodes = content().filter((node) => node instanceof Node);
    if (nodes[0] !== sheet.firstChild) sheet.replaceChildren(...nodes);
  };
  overlay = { sheet, render };
  render();
  if (!sheet.open) {
    at("view").append(sheet);
    sheet.showModal();
  }
  sheet.scrollTop = 0;
}

/** @param {Row} row */
function inspect(row) {
  show("Decision", () => {
    const current = rowsOf(answers.get(keyOf()) ?? {}).find((one) => one.id === row.id) ?? row;
    return [
      h("button", { class: "btn", click: () => history.back() }, "Close"),
      h("h2", {}, preview(current.sentence)),
      h("p", { class: "mid" }, aboutOf(current.about), " · ", date(current.saidAt)),
      detail(current, true),
    ];
  });
  void readDetail(row.id);
}

/** @param {Row} [row] @param {string[]} [projects] */
function edit(row, projects = []) {
  const title = row ? "Edit decision" : "Add";
  const field = /** @type {HTMLTextAreaElement} */ (
    h("textarea", { "aria-label": "Decision", maxlength: 2000, rows: 5 })
  );
  field.value = row?.sentence ?? "";
  const project = /** @type {HTMLInputElement} */ (
    h("input", {
      "aria-label": "Project",
      placeholder: "Project name",
      list: "projects",
      hidden: true,
    })
  );
  const scope = /** @type {HTMLSelectElement} */ (
    h(
      "select",
      {
        "aria-label": "Where it holds",
        change: () => {
          project.hidden = scope.value === "everywhere";
          if (!project.hidden) project.focus();
        },
      },
      h("option", { value: "everywhere" }, "Everywhere"),
      h("option", { value: "project" }, "A project"),
    )
  );
  const error = h("p", { role: "alert" });
  let id = "";
  let previous = "";
  let retracting = false;
  const save = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        class: "btn primary",
        click: async () => {
          const text = field.value.trim();
          const name = project.value.trim().toLowerCase();
          if (!text || (!row && !project.hidden && !name)) {
            error.textContent = !text ? "Write a decision first." : "Enter a project name.";
            return;
          }
          const body = row
            ? {
                text,
                decision: row.id,
                ...("sampled" in row && row.sampled ? { sampled: true } : {}),
              }
            : { text, applies: project.hidden ? "everywhere" : [name] };
          const key = JSON.stringify(body);

          save.disabled = field.disabled = project.disabled = scope.disabled = true;
          error.textContent = "Saving…";
          try {
            // Keep the old id until undo is confirmed, even if the draft changes again.
            if (!row && id && previous !== key) retracting = true;
            if (retracting) {
              await retract(id);
              retracting = false;
              id = "";
            }
            if (!id || previous !== key) id = crypto.randomUUID();
            previous = key;
            await send(row ? "reword" : "add", { id, ...body });
          } catch (e) {
            const failure = e instanceof NoAnswer ? e : undefined;
            if (!retracting && (failure?.status === 400 || failure?.status === 409)) id = "";
            error.textContent =
              failure?.detail ||
              (!row && failure?.status === 400
                ? "Check the decision and project name."
                : "Not saved. Try again.");
            save.disabled = field.disabled = project.disabled = scope.disabled = false;
            if (!field.isConnected) reopen();
            return;
          }
          saves++;
          details.clear();
          if (field.isConnected)
            await new Promise((resolve) => {
              addEventListener("popstate", resolve, { once: true });
              history.back();
            });
          await refresh();
          if (place().view === "decisions") {
            if (!row) {
              const added = rowsOf(answers.get(keyOf()) ?? {}).find((one) => one.id === id);
              const { project } = choices();
              if (!added || !matches(added)) search = "";
              choose({
                list: "force",
                permissions: "no",
                project: added && inProject(added, project) ? project : "any",
              });
              scrollTo(0, 0);
            } else if (!document.querySelector(`[data-key="list-${CSS.escape(row.id)}"]`)) {
              search = row.id;
              choose({ list: "all", project: "any" });
              scrollTo(0, 0);
            }
          }
          say("Saved");
        },
      },
      "Save",
    )
  );
  const form = h(
    "div",
    { class: "editor" },
    h("h2", {}, title),
    field,
    !row && [
      h("label", {}, "Where it holds", scope),
      project,
      h(
        "datalist",
        { id: "projects" },
        projects.map((value) => h("option", { value })),
      ),
    ],
    error,
    h(
      "div",
      { class: "act" },
      h("button", { class: "btn", click: () => history.back() }, "Cancel"),
      save,
    ),
  );
  function present() {
    show(title, () => [form]);
    field.focus();
  }
  function reopen() {
    if (overlay) overlay.sheet.addEventListener("close", reopen, { once: true });
    else present();
  }
  present();
}

/** @param {() => void} more */
const moreButton = (more) =>
  h(
    "button",
    { class: "more", "data-key": "more", click: more },
    loadingMore ? "Loading" : "Show more",
  );

/** What happened, under the day it happened on. @param {Activity} answer @param {"h2" | "h3"} heading */
function byDay({ rows, decisions }, heading) {
  const today = date(new Date().toISOString());
  return [...Map.groupBy(rows, ({ at }) => date(at))].flatMap(([day, some]) => [
    h(heading, { class: "day" }, day === today ? "Today" : day),
    ...some.map((one) => happening(one, decisions)),
  ]);
}

/** The feed opens without waiting on the feeder. @param {import("../page-data.ts").Feed["entries"]} entries */
async function previews(entries) {
  const ids = entries.flatMap((e) => (e.search ? [e.search] : []));
  if (!ids.length) return;
  /** @type {Record<string, string>} */
  let words = {};
  try {
    words = await send("previews", { ids });
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
  }
  for (const entry of entries) if (entry.search) entry.query = words[entry.search] ?? null;
  if (answers.get(keyOf())?.entries?.includes(entries[0])) draw();
}

/** @param {any} answer */
function activityViews(answer) {
  const [name, asked] = route();
  const views = seg("View", { feed: "Feed", activity: "Trouble" }, name, (key) => {
    location.hash = key === "feed" ? "#activity" : diagnostics;
  });
  if (name === "activity") return [views, ...activity(answer)];
  const state = /** @type {Health} */ (answer.health).state;
  const alert = answer.alert ?? (state === "silent" || state === "behind" ? HEALTH[state][1] : "");
  return [
    views,
    alert && h("a", { class: "feed-alert", href: diagnostics }, h("span", {}, alert), " · Trouble"),
    feed(
      answer,
      asked.only,
      open,
      flip,
      inspect,
      (only) => choose({ only }),
      loadMore,
      loadingMore,
    ),
  ];
}

/** @param {Activity & {summary: Overview}} answer @returns {Child[]} */
function activity(answer) {
  const { next, split, rows, summary } = answer;
  const { show = "all", range = "30d" } = route()[1];
  if (show === "highlights") {
    /** @param {string} title @param {Happening[]} group @param {string} [cursor] */
    function part(title, group, cursor) {
      if (!group.length) return false;
      const expanded = open.has(title);
      const total = cursor ? summary.measures.used.count : group.length;
      return h(
        "section",
        {},
        h("h2", { class: "hd" }, title),
        h(
          "div",
          { class: "box" },
          byDay({ ...answer, rows: expanded ? group : group.slice(0, 3) }, "h3"),
          ((!expanded && total > 3) || cursor) &&
            h(
              "button",
              {
                class: "more",
                "data-key": title,
                click: () => {
                  open.add(title);
                  if (cursor) void loadMore(cursor);
                  else draw();
                },
              },
              cursor && loadingMore ? "Loading" : `Show all (${count(total)})`,
            ),
        ),
      );
    }
    const isTrouble = (/** @type {Happening} */ one) =>
      one.kind === "failed" || one.kind === "refused";
    return [
      week(summary),
      part(
        "Trouble",
        rows.filter((one) => isTrouble(one) && !one.failure?.end),
      ),
      part(
        "What to look at",
        rows.filter((one) => one.kind !== "used" && !isTrouble(one)),
      ),
      part(
        "What helped",
        rows.filter((one) => one.kind === "used"),
        next,
      ),
      part(
        "Recovered",
        rows.filter((one) => one.failure?.end),
      ),
      rows.length === 0 && empty("No highlights this week", "acorn"),
      h("a", { class: "more", href: address("activity", { show: "all", range }) }, "Everything"),
    ];
  }
  const measure = Object.entries(FILTERS).find(([kind]) => kind === show)?.[1];
  return [
    h(
      "div",
      { class: "top" },
      seg("Level", LEVELS, show, (show) => choose({ show })),
    ),
    h(
      "div",
      { class: "top" },
      h("span", { class: "meta" }, healthLine(summary.health, summary.errors, range)),
      seg("Range", { "2d": "2d", "7d": "7d", "30d": "30d" }, range, (range) => choose({ range })),
    ),

    measure &&
      h(
        "button",
        {
          ...{ class: "btn chip", "data-key": "filter", "aria-label": `Remove filter ${measure}` },
          click: () => choose({ show: "all" }),
        },
        `${measure}, ${range}`,
        h("span", { "aria-hidden": "true" }, "×"),
      ),
    split &&
      h(
        "p",
        { class: "meta note" },
        Object.entries(HAD)
          .map(([had, words]) => `${count(split[/** @type {keyof typeof HAD} */ (had)])} ${words}`)
          .join(", "),
      ),
    h(
      "div",
      { class: "box" },
      byDay({ ...answer, rows }, "h2"),
      rows.length === 0 && empty("No activity"),
      next && moreButton(() => void loadMore(next)),
    ),
  ];
}

/** @param {string} before */
async function loadMore(before) {
  if (loadingMore) return;
  loadingMore = true;
  draw();
  const key = keyOf();
  const [name, asked] = route();
  try {
    let old = answers.get(key);
    do {
      const more = await read(name, { ...asked, before });
      if (answers.get(key) !== old) break;
      if (name === "feed" && key === keyOf()) void previews(more.entries);
      answers.set(key, {
        ...more,
        summary: old.summary,
        ...(name === "feed"
          ? { entries: [...old.entries, ...more.entries] }
          : { rows: [...old.rows, ...more.rows] }),
        decisions: { ...old.decisions, ...more.decisions },
      });
      old = answers.get(key);
      before = more.next;
    } while (asked.show === "highlights" && before && key === keyOf());
    trouble = undefined;
  } catch (error) {
    if (!(error instanceof NoAnswer)) throw error;
    trouble = error.why;
  }
  loadingMore = false;
  draw();
}

/** @param {Happening} one */
function happened({ kind, decisions, messages, failure, unsure, never }) {
  const [told, what] = decisions.length ? [decisions, "decision"] : [messages, "message"];
  if (kind === "told") return `Told ${count(told.length)} ${what}${told.length === 1 ? "" : "s"}`;
  if (kind === "failed") return failure?.sentence ?? "The memory could not finish a task.";
  const words = {
    refused: "The memory could not save an item. Check whether it was saved before trying again.",
    repeated: "Decision repeated",
    used: decisions.length ? "named your decision" : "named your message",
  };
  if (kind === "expired")
    return never ? "Told something you never decided" : "Told an expired decision";
  if (kind === "ignored")
    return unsure
      ? "The judges couldn’t tell whether this session went against a decision"
      : "Went against a decision";
  if (kind === "crossed")
    return unsure
      ? "The judges couldn’t tell whether this session worked on another session’s task"
      : "Worked on another session’s task";
  return words[kind];
}

/** One thing that happened. It opens to the decisions and messages behind it. */
function happening(/** @type {Happening} */ one, /** @type {Record<string, Row>} */ known) {
  const { id, level, session, decisions, messages, wholeDay, failure, had } = one;
  const rows = decisions.flatMap((id) => known[id] ?? []);
  const only = rows.length === 1 && !messages.length ? rows[0] : undefined;
  const has = rows.length > 0 || messages.length > 0;
  const isOpen = has && open.has(id);
  const first = rows[0]?.sentence ?? messages[0]?.words;
  const time = h("time", { datetime: one.at }, clock(one.at));
  const end = failure?.end;
  const used = one.kind === "used";
  const line = [
    dot(one.unsure ? "" : level),
    h(
      "span",
      { class: used ? "event citation" : "event" },
      h(
        "span",
        {},
        session && h("strong", {}, session, used ? " " : " · "),
        happened(one),
        had && ` (${HAD[had]})`,
      ),
      failure
        ? h(
            "span",
            { class: "interval mid small" },
            wholeDay ? `Last seen ${date(one.at)}` : time,
            !wholeDay &&
              (end
                ? ` – Recovered ${date(end) === date(one.at) ? "" : date(end) + ", "}${clock(end)}.`
                : " · Still happening."),
          )
        : !wholeDay && time,
      failure &&
        !wholeDay &&
        !end &&
        failure.advice &&
        h("span", { class: "small" }, failure.advice),
      first && !(isOpen && !only) && h("span", { class: "mid small clip" }, preview(first)),
    ),
  ];
  if (!has) return h("div", { class: "row" }, ...line);
  return h(
    "div",
    {},
    h(
      "button",
      {
        class: "row",
        "aria-expanded": isOpen,
        "data-key": id,
        click: () => {
          if (!isOpen && one.caseId) opened(one.caseId);
          flip(id, only?.id);
        },
      },
      ...line,
    ),
    isOpen && only && detail(only),
    isOpen &&
      messages.map(({ session, words }) =>
        h(
          "div",
          { class: "item" },
          h("div", { class: "q" }, quote(words)),
          h("div", { class: "meta" }, session),
        ),
      ),
    isOpen && !only && rows.flatMap((row) => entry(row, id)),
  );
}

/** Opens or closes a row, and reads the decision it is about. @param {string} key @param {string} [decision] */
function flip(key, decision) {
  if (open.delete(key)) return draw();
  open.add(key);
  if (decision) void readDetail(decision);
  draw();
}
/** @param {string} id */
async function readDetail(id) {
  if (details.get(id) instanceof NoAnswer) details.delete(id);
  try {
    details.set(id, await read("decision", { id }));
  } catch (error) {
    details.set(id, error instanceof NoAnswer ? error : new NoAnswer("failed"));
  }
  draw();
}

/** @param {Row["about"]} about */
const aboutOf = (about) =>
  about === "everywhere" ? "Everywhere" : about === "unknown" ? "No project" : about.join(", ");
/** How it stands, where that is not simply that it holds. @param {Row} row */
const stateOf = ({ state, askFirst, due }) =>
  askFirst ? "Hold" : state !== "holds" ? STATES[state] : due ? "Due" : "";

/** An icon for each way to stand that has a label, so that they can be told apart at a glance. */
const MARKS = {
  hold: "M9 6v12M15 6v12",
  due: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7.5V12l3 2",
  replaced: "M4 9h15l-4-4M20 15H5l4 4",
  ended: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M8 12h8",
  happened: "m4 12.5 5 5L20 6.5",
  withdrawn: "m6 6 12 12M18 6 6 18",
  once: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 11.5v1",
  again: "M4 11a8 8 0 0 1 14-4.5L20 9M20 4v5h-5M20 13a8 8 0 0 1-14 4.5L4 15M4 20v-5h5",
  stale: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7.5V12l3 2",
  leaning: "M4 14c2.7-5 5.3-5 8-2s5.3 3 8-2",
  unsure: "M8.5 9a3.5 3.5 0 1 1 5.2 3c-1.2.7-1.7 1.3-1.7 2.5M12 18.5v.01",
};
/** @param {Row} row */
function standingOf(row) {
  const words = stateOf(row);
  if (!words) return;
  const kind = row.askFirst ? "hold" : row.state === "holds" ? "due" : row.state;
  return h(
    "span",
    { class: `state ${kind}` },
    svg(
      "svg",
      { viewBox: "0 0 24 24", "aria-hidden": "true" },
      svg("path", { d: MARKS[/** @type {keyof typeof MARKS} */ (kind)] }),
    ),
    words,
  );
}

/** What shows how a decision stands, with its link. @param {Seen} seen @returns {Child[]} */
const seenAs = ({ at, words, whose, link }) => [
  words ? `${date(at)}: ` : date(at),
  link
    ? h("a", { class: "out", href: link, target: "_blank", rel: "noopener noreferrer" }, words)
    : words && (whose === "github" ? words : quoted(preview(words))),
];

/** Activity expands in place. Only Decisions rows can be swiped.
 * @param {Row} row @param {string} where */
function entry(row, where) {
  const { id, sentence, about, saidAt } = row;
  const key = `${where}-${id}`;
  const list = where === "list";
  const isOpen = open.has(key);
  const attempt = list && taps.get(id);
  const button = h(
    "button",
    {
      class: row.listed ? "dec" : "dec over",
      "aria-expanded": list ? undefined : isOpen,
      "aria-haspopup": list ? "dialog" : undefined,
      "data-key": key,
      click: () => (list ? inspect(row) : flip(key, id)),
    },
    h("span", { class: "t" }, preview(sentence)),
    row.permission &&
      h(
        "span",
        { class: "mid" },
        "Permission · ",
        row.permission.all ? "all sessions" : row.permission.session,
      ),
    row.untilAt && h("time", { class: "mid" }, `Until ${moment(row.untilAt)}`),
    h(
      "span",
      { class: "meta" },
      attempt &&
        attempt.why &&
        h("strong", {}, attempt.step === "saving" ? "Not saved" : "Not undone"),
      h("span", { class: "about" }, aboutOf(about)),
      standingOf(row),
      h("time", {}, date(saidAt)),
    ),
  );
  if (!list) return h("div", {}, button, isOpen && detail(row));
  const label = h("span", { class: "answer-label", "aria-hidden": "true" });
  const wrap = h("div", { class: "swipe-row" }, label, button);
  const direction = row.listed ? "left" : partOf(row) === "over" ? "right" : "none";
  if (direction === "right") button.setAttribute("data-restore", "");
  swipe(
    wrap,
    button,
    label,
    (right) => {
      receipt = row.id;
      void answerRow(row, right ? "still true" : "outdated");
    },
    direction,
  );
  return wrap;
}

/** The owner's words behind a decision, where it came from and what became of it. @param {Row} row */
function detail(row, folded = false) {
  const expanded =
    document.querySelector(".decision-sheet .exchange")?.getAttribute("aria-expanded") === "true";
  const read = details.get(row.id);
  const more = read instanceof NoAnswer ? undefined : read;
  const {
    source,
    history = [],
    previous = [],
    shown,
    lasts,
    until,
    untilAt,
    ended,
    accepted,
  } = more ?? {};
  const answer = accepted ?? source?.answering;
  const heading = accepted ? "Agreed to" : "Answering";
  const body = h("dd", { hidden: folded && !expanded }, answer && quote(answer));
  const toggle = h(
    "button",
    {
      class: "exchange link",
      "aria-label": heading,
      "aria-expanded": expanded,
      click: () => {
        body.hidden = !body.hidden;
        toggle.setAttribute("aria-expanded", String(!body.hidden));
      },
    },
    heading,
  );
  /** @param {string} name @param {...(Child | Child[])} what */
  const line = (name, ...what) =>
    what.flat().some(Boolean) ? [h("dt", {}, name), h("dd", {}, ...what)] : [];
  return h(
    "div",
    { class: "open" },
    h(
      "dl",
      {},
      h("dt", {}, "Said"),
      h("dd", { class: "owner" }, quote(row.words)),
      answer && [h("dt", {}, folded ? toggle : heading), body],
      line("Said at", moment(row.saidAt)),
      row.permission &&
        line(
          "Permission",
          row.permission.all ? "all sessions" : row.permission.session,
          row.permission.sensitive && " · Other sessions must ask first.",
        ),
      line("Source", source && `${source.session}, ${date(source.at)}, ${clock(source.at)}`),
      line("Session", source?.title),
      line("State", row.askFirst ? `Hold, ${STATES[row.state].toLowerCase()}` : STATES[row.state]),
      line("Ended", ended && `${moment(ended.at)} · ${ended.reason}`),
      line(
        "Lasts",
        untilAt
          ? `Until ${moment(untilAt)}`
          : lasts && lasts !== "standing" && (until ? `Until ${until}` : LASTS[lasts]),
      ),
      line("Due", row.due && seenAs(row.due)),
      line("Seen", shown && seenAs(shown)),
      line(
        "History",
        (history.length > 0 || previous.length > 0) &&
          h(
            "ol",
            { class: "past" },
            previous.map((text) => h("li", {}, preview(text))),
            history.map((one) =>
              h(
                "li",
                {},
                preview(one.sentence),
                (one.untilAt || one.until) &&
                  h("span", {}, `Until ${one.untilAt ? moment(one.untilAt) : one.until}`),
                h("span", {}, `${date(one.saidAt)}, ${STATES[one.state].toLowerCase()}`),
              ),
            ),
          ),
      ),
      read instanceof NoAnswer &&
        line(
          "More",
          `${NO_ANSWER[read.why]} `,
          h("button", { class: "link", click: () => void readDetail(row.id) }, "Try again"),
        ),
    ),
    actions(row),
    h("small", { class: "mono mid id" }, row.id),
  );
}

/** @param {Row} row @param {Tap["says"]} says */
async function answerRow(row, says) {
  const saved = await tap(row.id, { says, sampled: false }, () => stepped(row.id));
  if (saved) await settle(row.id, saved);
}

/** @param {Row} row */
function feedback(row) {
  const { id, correction } = row;
  const last = taps.get(id);
  const says = last?.says ?? correction?.says;
  const takeBack = async () => {
    const saved = last ?? correction;
    if (saved && (await undo(id, saved, () => stepped(id)))) {
      if (receipt === id) receipt = undefined;
      await settle(id, undefined);
    }
  };
  return (
    says &&
    became({ says, step: "saved", ...last }, id, (says) => void answerRow(row, says), takeBack)
  );
}

/** @param {string} decision @param {boolean} all */
function audienceButton(decision, all) {
  const id = crypto.randomUUID();
  const button = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        class: "btn",
        click: async () => {
          button.disabled = true;
          try {
            await send("audience", { id, decision, all });
          } catch {
            button.disabled = false;
            button.textContent = "Not saved. Try again.";
            return;
          }
          saves++;
          details.delete(decision);
          await refresh();
          await readDetail(decision);
        },
      },
      all ? "Open to all sessions" : "Limit to original session",
    )
  );
  return button;
}

/** @param {Row} row */
function actions(row) {
  const { id, listed } = row;
  const last = taps.get(id);
  const busy = last && !last.why;
  return h(
    "div",
    {},
    h("div", { class: "foot" }, feedback(row)),
    h(
      "div",
      { class: "choices", role: "group", "aria-label": preview(row.sentence) },
      listed && row.permission && audienceButton(id, !row.permission.all),
      listed && h("button", { class: "btn", disabled: busy, click: () => edit(row) }, "Edit"),
      TAPS.filter(([one]) => (one === "still true") !== listed).map(([one, label]) =>
        h(
          "button",
          {
            class: "btn",
            "data-key": `${one}-${id}`,
            "aria-disabled": Boolean(busy),
            disabled: busy,
            click: () => {
              receipt = undefined;
              void answerRow(row, one);
            },
          },
          label,
        ),
      ),
    ),
  );
}

/**
 * @param {{ says: Tap["says"], step: Tap["step"] | "saved", why?: Tap["why"] }} last
 * @param {string} id
 * @param {(says: Tap["says"]) => void} send
 * @param {() => void} takeBack
 */
function became({ says, step, why }, id, send, takeBack) {
  const done = TAPS.find(([one]) => one === says)?.[2];
  if (why)
    return h(
      "span",
      { class: "became" },
      dot("bad"),
      step === "saving" ? `${TAPS.find(([one]) => one === says)?.[1]} not saved` : "Not undone",
      why === "signed out"
        ? h("button", { click: () => location.reload() }, "Sign in")
        : h(
            "button",
            {
              "data-key": `after-${id}`,
              click: () => (step === "saving" ? send(says) : takeBack()),
            },
            "Retry",
          ),
    );
  if (step !== "saved")
    return h("span", { class: "became mid" }, step === "saving" ? "Saving" : "Undoing");
  return h(
    "span",
    { class: "became" },
    dot("ok"),
    done,
    h(
      "button",
      { "data-key": `after-${id}`, click: takeBack, "aria-label": `Undo ${done}` },
      "Undo",
    ),
  );
}

/** After a step that is not the last: draws it, and says a failure to a screen reader. @param {string} id */
function stepped(id) {
  const { why, step } = taps.get(id) ?? {};
  if (why) say(step === "saving" ? "Not saved" : "Not undone");
  draw();
}
/**
 * A correction was saved or undone. The row stays where it is until the view is read again, so
 * nothing moves under a finger, and only says how it stands now.
 * @param {string} id
 * @param {Row["correction"]} correction
 */
async function settle(id, correction) {
  saves++;
  if (!correction || place().view !== "today") forgetAnswer(id);
  const rows = [...answers.values()]
    .flatMap(rowsOf)
    .concat(review ?? [])
    .filter((row) => row.id === id);
  for (const row of rows)
    if (correction) row.correction = correction;
    else delete row.correction;
  const done = TAPS.find(([says]) => says === correction?.says)?.[2];
  say(done ? `${done}, saved` : "Undone");
  draw();
  if (place().view === "today") return;
  await readDetail(id);
  const now = details.get(id);
  if (!now || now instanceof NoAnswer) return;
  for (const row of rows)
    Object.assign(row, {
      state: now.state,
      listed: now.listed,
      correction: now.correction,
      askFirst: now.askFirst,
      due: now.due,
      untilAt: now.untilAt,
    });
  if (place().view === "decisions") await refresh();
  draw();
}
/** @param {string} words */
const say = (words) => (at("say").textContent = words);

/** @param {Settings} answer @returns {Child[]} */
function settings({
  capacity,
  on,
  sessions,
  today,
  limit,
  reading,
  judging,
  judgingLimit,
  steps,
  cost,
  costOf,
  listed,
  server,
  health,
}) {
  /** @param {Child} name @param {Child} value */
  const line = (name, value) =>
    h("div", { class: "set" }, h("span", { class: "mid" }, name), h("span", {}, value));
  return [
    h(
      "div",
      { class: "box" },
      line(
        "Server record",
        `${capacity.used.toLocaleString("en-US")} of about ${capacity.estimate.toLocaleString("en-US")} items`,
      ),
      capacity.warning &&
        h(
          "p",
          { role: "alert" },
          "Server memory is running low. A larger record may stop the server from opening.",
        ),
    ),
    h(
      "div",
      { class: "box" },
      line(
        h(
          "div",
          { class: "setting-label" },
          h("h2", {}, "Pause the memory"),
          h(
            "div",
            { class: "meta" },
            "While paused, sessions hear nothing until you turn the memory back on.",
          ),
          turning && h("div", { class: "meta" }, turning === "saving" ? "Saving" : "Not saved"),
        ),
        h("button", {
          class: "sw",
          role: "switch",
          "aria-label": "Pause the memory",
          "aria-checked": !on,
          "aria-busy": turning === "saving",
          "data-key": "switch",
          click: () => void flick(on),
        }),
      ),
    ),
    heading(["Sessions"]),
    h(
      "div",
      { class: "box" },
      sessions.length
        ? sessions.map(({ id, name, last, on, pending }) => {
            const state = changing.get(id);
            return line(
              h(
                "div",
                { class: "setting-label" },
                name,
                h(
                  "div",
                  { class: "meta" },
                  last ? since(last, (ago) => `Last active ${ago} ago`) : "No activity yet",
                ),
                pending && h("div", { class: "meta" }, "Waiting for the computer"),
                state && h("div", { class: "meta" }, state.saving ? "Saving" : "Not saved"),
              ),
              h("button", {
                class: "sw",
                role: "switch",
                "aria-label": name,
                "aria-checked": on,
                "aria-busy": state?.saving ?? false,
                "data-key": `session-${id}`,
                click: () => void flickSession(id, !on),
              }),
            );
          })
        : empty("No connected sessions", "stump"),
    ),
    heading(["Cost"]),
    h(
      "div",
      { class: "box" },
      line(
        "Today",
        limit === undefined ? dollars(today) : `${dollars(today)} of ${dollars(limit)}`,
      ),
      line("Reading today", dollars(reading)),
      line(
        "Judging today",
        judgingLimit === undefined
          ? dollars(judging)
          : `${dollars(judging)} of ${dollars(judgingLimit)}`,
      ),
      line("Last 30 days", dollars(cost.find((one) => one.days === 30)?.usd ?? 0)),
    ),
    h(
      "details",
      { class: "settings-details", open: !!document.querySelector(".settings-details[open]") },
      h("summary", {}, "Details"),
      heading(["Sync"]),
      h(
        "div",
        { class: "box" },
        line("Last sync", health.last ? since(health.last, (ago) => `${ago} ago`) : "Never"),
        steps.map(({ step, waiting, oldest }) =>
          line(
            named(step),
            waiting === null
              ? "Unknown"
              : waiting === 0
                ? "Up to date"
                : oldest
                  ? since(oldest, (ago) => `${count(waiting)} waiting, ${ago}`)
                  : `${count(waiting)} waiting`,
          ),
        ),
        line("Current decisions", count(listed)),
        server.map(({ name, value }) => line(name, value)),
      ),
      .../** @type {const} */ (["steps", "models"]).flatMap((part) =>
        costOf[part].length
          ? [
              heading([part === "steps" ? "By step, 30 days" : "By model, 30 days"]),
              h(
                "div",
                { class: "box" },
                costOf[part].map(({ name, usd }) => line(name, dollars(usd))),
              ),
            ]
          : [],
      ),
    ),
  ];
}

/** @param {string} id @param {boolean} on */
async function flickSession(id, on) {
  if (changing.get(id)?.saving) return;
  changing.set(id, { saving: true, on });
  draw();
  try {
    const saved = await changeSession(id, on);
    saves++;
    for (const answer of answers.values()) {
      const row = answer.sessions?.find(
        (/** @type {Settings["sessions"][number]} */ one) => one.id === id,
      );
      if (row) Object.assign(row, saved);
    }
    changing.delete(id);
    say(saved.on ? "Session on" : "Session off");
  } catch {
    changing.set(id, { saving: false, on });
    say("Not saved");
  }
  draw();
}

/** The switch moves only once the server has said so. @param {boolean} on */
async function flick(on) {
  if (turning === "saving") return;
  turning = "saving";
  draw();
  try {
    const now = await turn(on);
    saves++;
    for (const answer of answers.values()) answer.on = now.on;
    turning = "";
    say(now.on ? "Memory on" : "Memory off");
  } catch {
    turning = "failed";
    say("Not saved");
  }
  draw();
}

// What happens around it

addEventListener("pointerdown", () => (pressing = true), true);
for (const end of ["pointerup", "pointercancel"])
  addEventListener(
    end,
    // The click comes right after the finger is up.
    () =>
      setTimeout(() => {
        pressing = false;
        if (isWaiting) {
          isWaiting = false;
          draw();
        }
      }),
    true,
  );
addEventListener("hashchange", () => {
  dismiss();
  receipt = undefined;
  search = "";
  arrive();
  scrollTo(0, 0);
});
addEventListener("online", () => void refresh());
addEventListener("offline", () => {
  trouble = "offline";
  draw();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void refresh();
});
arrive();

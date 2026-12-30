/** The page itself, in a document without a browser, over the real handlers and made-up data. */
import assert from "node:assert/strict";
import { before, beforeEach, test } from "node:test";
import { Window } from "happy-dom";
import { createPage } from "../src/page.ts";
import { createPageData } from "../src/page-data.ts";
import { readPageFiles } from "../src/page-files.ts";
import { madeUp } from "../src/page-made-up.ts";
import { does, said, shown, tap } from "./helpers/items.ts";

const AT = "https://memory.example";
const window = new Window({ url: `${AT}/` });
const document = window.document as unknown as {
  title: string;
  body: { innerHTML: string };
  querySelector(css: string): Element | null;
  querySelectorAll(css: string): Iterable<Element>;
};
interface Element {
  textContent: string;
  getAttribute(name: string): string | null;
  click(): void;
  querySelector(css: string): Element | null;
}

/** What the network does: works, is gone, or loses the answer after the server did its work. */
let network: "works" | "gone" | "loses answers" = "works";
let page: ReturnType<typeof createPage>;
let sent: { says?: string }[] = [];
let asking = 0;

const send = async (path: string, how: RequestInit = {}) => {
  asking++;
  try {
    return await answerTo(path, how);
  } finally {
    asking--;
  }
};
const answerTo = async (path: string, how: RequestInit) => {
  if (network === "gone") throw new TypeError("There is no network.");
  const request = new Request(new URL(path, AT), {
    ...how,
    headers: { ...(how.headers as Record<string, string>), origin: AT },
  });
  if (how.body) sent.push(JSON.parse(String(how.body)));
  const answer = await page(request);
  if (network === "loses answers") throw new TypeError("The connection was lost.");
  return answer;
};
/** Until nothing is asked any more, and what came is drawn. */
const settled = async () => {
  do await new Promise((resolve) => setTimeout(resolve, 5));
  while (asking > 0);
  await new Promise((resolve) => setTimeout(resolve, 5));
};
const go = async (hash: string) => {
  window.location.hash = "";
  await settled();
  window.location.hash = hash;
  await settled();
};
const serve = async (kind: Parameters<typeof madeUp>[0], timeZone?: string) => {
  const store = await madeUp(kind, new Date(), timeZone);
  const files = await readPageFiles();
  page = createPage({
    data: () => createPageData(store),
    files,
    identify: async () => ({ owner: true }),
  });
  return store;
};
/** Only a boolean is ever asserted: to print a node that differs, Node would walk the whole document. */
const hasMarkup = () => document.querySelector("main img, main script") !== null;
const text = (css: string) => document.querySelector(css)?.textContent ?? "";
async function inspect(id: string) {
  document.querySelector(`[data-key="list-${id}"]`)?.click();
  await settled();
}
const button = (within: Element | undefined, key: string) =>
  within?.querySelector(`[data-key="${key}"]`) as Element;

before(async () => {
  await serve("some");
  const html = new TextDecoder().decode((await readPageFiles())["index.html"] as Uint8Array);
  document.body.innerHTML = /<body>(.*)<\/body>/s.exec(html)?.[1] ?? "";
  const given = ["document", "Node", "location", "history", "CSS", "ResizeObserver"] as const;
  for (const name of given)
    Object.defineProperty(globalThis, name, { configurable: true, value: window[name] });
  Object.assign(globalThis, {
    addEventListener: window.addEventListener.bind(window),
    ...{ scrollTo: () => undefined, setInterval: () => 0, fetch: send },
  });
  await import(new URL("../src/page/view.js", import.meta.url).href);
  await settled();
});
beforeEach(() => {
  network = "works";
  sent = [];
});

test("decision partitions cover each row once with listed rows first by default", async () => {
  await serve("some");
  const ids = () =>
    [...document.querySelectorAll(".dec")].map((row) => row.getAttribute("data-key")?.slice(5));
  await go("#decisions");
  const force = ids();
  assert.deepEqual(force, ["d10", "d9", "prices-1", "d8", "release-notes", "d6", "d4", "d3", "d0"]);
  await go("#decisions?list=once");
  const once = ids();
  assert.deepEqual(once, ["d7", "d5", "d1"]);
  await go("#decisions?list=over");
  const over = ids();
  assert.deepEqual(over, ["d11", "d2"]);
  await go("#decisions?list=ended");
  assert.deepEqual(ids(), over);
  await go("#decisions?list=all");
  assert.deepEqual(ids().sort(), [...force, ...once, ...over].sort());
});

test("text from the record is shown as text, whatever is in it", async () => {
  await serve("much");
  for (const hash of [
    "#overview",
    "#decisions",
    "#decisions?list=ended",
    "#activity",
    "#activity?show=highlights",
  ]) {
    await go(hash);
    assert.ok(!hasMarkup(), hash);
  }
  // The row and all that opens under it.
  await go("#decisions");
  assert.ok(text(".dec").includes("<img src=x onerror="));
  document.querySelector(".dec")?.click();
  await settled();
  assert.ok(text(".open").includes("<script>"));
  assert.ok(!hasMarkup());
});

test("corrected decision details pair state with duration and show remaining history conditions", async () => {
  const { record } = await serve("none");
  const limit = { lasts: "until", until: "the pier opens" } as const;
  for (const item of [
    ...said("dock", 1, limit),
    ...said("boat", 2, { lasts: "once" }),
    ...said("gate", 3, { ...limit, ...does("narrows", "dock") }),
    ...said("sail", 4, limit),
    tap("dock", "only once", 5),
    tap("boat", "still true", 6),
    tap("gate", "outdated", 7),
    tap("sail", "wrong", 8),
  ])
    await record.add(item);

  await go("#decisions?list=all");
  const details = async (id: string) => {
    await inspect(id);
    const labels = [...document.querySelectorAll(".open dt")].map((node) => node.textContent);
    const values = [...document.querySelectorAll(".open dd")];
    const field = (name: string) => values[labels.indexOf(name)]?.textContent;
    return [field("State"), field("Lasts")];
  };
  assert.deepEqual(await details("boat"), ["In force", undefined]);
  assert.deepEqual(await details("dock"), ["Once", "Once"]);
  assert.ok(text(".open .past").includes("Until the pier opens"));
  assert.deepEqual(await details("gate"), ["Ended", "Until the pier opens"]);
  assert.ok(text(".open .past").includes("dock"));
  assert.ok(!text(".open .past").includes("the pier opens"));
  assert.deepEqual(await details("sail"), ["Rejected", "Until the pier opens"]);
});

test("a tap that failed is never shown as saved, and sent again it is saved once", async () => {
  const store = await serve("some");
  await go("#decisions");
  await inspect("d4");
  const hold = () => document.querySelector(".open") ?? undefined;
  network = "loses answers";
  button(hold(), "outdated-d4").click();
  assert.ok(hold()?.textContent.includes("Saving"));
  await settled();
  const failed = hold()?.textContent ?? "";
  assert.ok(failed.includes("It's over not saved") && !failed.includes("Undo"), failed);
  assert.equal(button(hold(), "outdated-d4").getAttribute("aria-disabled"), "false");
  assert.ok(!text("#say").includes("Ended"));

  network = "works";
  button(hold(), "after-d4").click();
  await settled();
  assert.ok(hold()?.textContent.includes("EndedUndo"));
  assert.equal(button(hold(), "still true-d4").getAttribute("aria-disabled"), "false");
  const corrections = async () =>
    (await store.record.items()).filter(({ kind }) => kind === "correction").length;
  assert.equal(await corrections(), 1);

  // Undo that fails leaves it saved, and says so.
  network = "gone";
  button(hold(), "after-d4").click();
  await settled();
  assert.ok(hold()?.textContent.includes("Not undone"));
  assert.equal(button(hold(), "still true-d4").getAttribute("aria-disabled"), "false");
  network = "works";
  button(hold(), "after-d4").click();
  await settled();
  assert.equal(text("#say"), "Undone");
  assert.equal(button(hold(), "outdated-d4").getAttribute("aria-disabled"), "false");
});

test("the four taps send the four things a correction can say", async () => {
  await serve("some");
  await go("#decisions");
  const says: unknown[] = [];
  await inspect("d4");
  for (const key of ["outdated", "still true", "only once", "wrong"]) {
    if (key === "wrong") {
      await go("#decisions");
      await inspect("d9");
    }
    const id = key === "wrong" ? "d9" : "d4";
    (document.querySelector(`[data-key="${key}-${id}"]`) as Element).click();
    await settled();
    says.push(sent.at(-1)?.says);
  }
  assert.deepEqual(says, ["outdated", "still true", "only once", "wrong"]);
});

test("one that is due says so, and links to what shows it", async () => {
  await serve("some");
  await go("#decisions");
  const row = document.querySelector('[data-key="list-prices-1"]');
  assert.equal(row?.querySelector(".state.due")?.textContent, "Due");
  row?.click();
  await settled();
  const link = document.querySelector(".open a");
  assert.ok(link?.textContent.startsWith("pull request #12 in harbor, merged"));
  assert.equal(link?.getAttribute("href"), "https://github.com/example/harbor/pull/12");
  assert.ok(link?.getAttribute("rel")?.split(" ").includes("noopener"));
  assert.ok(text(".open").includes("Due"));
});

test("days and times are those of the owner's zone, and both lists say which day", async () => {
  // Fourteen hours ahead of UTC, where neither this machine nor its runner is.
  const timeZone = "Pacific/Kiritimati";
  const store = await serve("some", timeZone);
  // Little happened today, so that the short list reaches the day before.
  const { days: all } = store;
  store.days = async (from, to) =>
    (await all(from, to)).map((daily, n, { length }) => {
      const none = { count: 0, of: 0, cases: [] };
      const { told, health } = daily;
      return n < length - 1
        ? daily
        : {
            ...{ ...daily, repeated: none, toldAfterOver: none, used: none },
            othersWork: { ...daily.othersWork, count: 0, cases: [], unsure: [] },
            ignored: { ...daily.ignored, count: 0, cases: [] },
            ...{ told: told.slice(-1), health: { ...health, failures: [], refused: [] } },
          };
    });
  const { rows } = (await createPageData(store).overview({ range: "7d" })).activity;
  const day = (at: string | Date) =>
    new Date(at).toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" });
  const today = day(new Date());
  const days = [...new Set(rows.map(({ at }) => day(at)))];
  assert.equal(days.length, 2);
  const heads = () => [...document.querySelectorAll(".day")].map((one) => one.textContent);
  const expected = days.map((one) => (one === today ? "Today" : one));
  await go("#activity?range=7d");
  const activity = await createPageData(store).activity({ range: "7d", show: "all" });
  const allDays = [...new Set(activity.rows.map(({ at }) => day(at)))];
  assert.deepEqual(
    heads(),
    allDays.map((one) => (one === today ? "Today" : one)),
  );
  const at = rows.find(({ wholeDay }) => !wholeDay)?.at ?? "";
  const how = { timeZone, hour: "numeric", minute: "2-digit" } as const;
  assert.equal(text("main time"), new Date(at).toLocaleTimeString("en-US", how));
  await go("#activity?show=all");
  assert.deepEqual(heads().slice(0, 2), expected.slice(0, 2));
});

test("a refresh confirms a session switch after a lost answer", async () => {
  await serve("some");
  await go("#settings");
  const first = () => document.querySelector('[data-key^="session-"]');
  for (const failure of ["gone", "loses answers"] as const) {
    network = failure;
    first()?.click();
    await settled();
    assert.equal(first()?.getAttribute("aria-checked"), "true");
    assert.ok(text("main").includes("Not saved"));
    network = "works";
    window.dispatchEvent(new window.Event("online"));
    await settled();
    const saved = failure === "loses answers";
    assert.equal(first()?.getAttribute("aria-checked"), String(!saved));
    assert.equal(text("main").includes("Waiting for the computer"), saved);
    assert.equal(text("main").includes("Not saved"), !saved);
  }
});

test("the switch moves only when the server has said so", async () => {
  const store = await serve("some");
  await go("#settings");
  const isPaused = () =>
    document
      .querySelector('[role=switch][aria-label="Pause the memory"]')
      ?.getAttribute("aria-checked");
  network = "gone";
  document.querySelector('[role=switch][aria-label="Pause the memory"]')?.click();
  await settled();
  assert.equal(isPaused(), "false");
  assert.ok(text("main").includes("Not saved"));
  network = "works";
  document.querySelector('[role=switch][aria-label="Pause the memory"]')?.click();
  await settled();
  assert.deepEqual([isPaused(), text("#env"), await store.isOn()], ["true", "Off", false]);
});

test("it says when it has no data, lost its connection, is behind or is signed out", async () => {
  await serve("none");
  await go("#overview");
  assert.equal(text("#env"), "No data");
  await serve("stale");
  await go("#overview");
  assert.equal(text("#env"), "Not syncing");
  network = "gone";
  await go("#overview");
  assert.equal(text("#env"), "Offline");
  assert.ok(text(".old").startsWith("As of "));
  network = "works";
  page = async () => new Response(null, { status: 401 });
  await go("#overview");
  assert.equal(text("#env"), "Signed out");
});

test("Weekly repeats compare seven days with the time before the memory", async () => {
  const store = await serve("some");
  const { measures, before } = await createPageData(store).overview({ range: "7d" });
  assert.deepEqual(before, { count: 51, of: 1240 });
  const { count, of } = measures.repeated;
  const sentence = `In the last 7 days, you repeated a decision ${((count / of) * 100).toFixed(1)} times per 100 messages`;
  await go("#activity?show=highlights");
  assert.equal(text("main .weekly"), sentence + ", compared with 4.1 before you had the memory.");
  assert.equal(text("main").split("before you had the memory").length, 2);
  const earlier = await store.before?.();
  assert.ok(earlier);
  store.before = async () => ({ ...earlier, typed: 0 });
  await go("#activity?show=highlights");
  assert.equal(text("main .weekly"), sentence + ".");
  store.before = async () => undefined;
  await go("#activity?show=highlights");
  assert.equal(text("main .weekly"), sentence + ".");
});

const headings = () =>
  [...document.querySelectorAll("main section h2")].map((one) => one.textContent);

test("Activity shows only the last observed day for trouble without recovery times", async () => {
  const store = await serve("some", "America/New_York");
  const days = store.days;
  const daily = (await days("2000-01-01", "2099-01-01")).at(-3);
  assert.ok(daily);
  store.days = async () => [daily];
  await go("#activity?show=highlights");
  const day = new Date(daily.day).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
  assert.equal(text("section .interval"), `Last seen ${day}`);
  assert.equal(text("section .interval + .small"), "");
});

test("Activity groups a day with every kind of evidence and leaves out empty parts", async () => {
  const store = await serve("some");
  const days = store.days;
  store.days = async (from, to) => {
    const all = await days(from, to);
    const today = all.at(-1);
    const yesterday = all.at(-2);
    assert.ok(today && yesterday);
    const at = today.madeAt;
    return [
      {
        ...today,
        repeated: {
          ...today.repeated,
          of: 100,
          count: 1,
          cases: [{ at, session: "quay-session", decision: "d8", message: "m11", had: "given" }],
        },
        ignored: {
          ...yesterday.ignored,
          cases: yesterday.ignored.cases.map((one) => ({ ...one, at })),
        },
        toldAfterOver: {
          ...yesterday.toldAfterOver,
          cases: yesterday.toldAfterOver.cases.map((one) => ({ ...one, at })),
        },
      },
    ];
  };
  await go("#activity?show=highlights");
  assert.match(text(".weekly"), /1\.0 time per 100 messages/);
  assert.deepEqual(headings(), ["Trouble", "What to look at", "What helped", "Recovered"]);
  document.querySelector("section:nth-of-type(2) button.more")?.click();
  const parts = [...document.querySelectorAll("main section")].map((one) => one.textContent);
  assert.equal([...document.querySelectorAll("section:nth-of-type(3) .row")].length, 2);
  assert.match(parts[2] ?? "", /named your decision/);
  for (const words of [
    "Went against a decision",
    "Told an expired decision",
    "Worked on another session’s task",
    "Decision repeated",
  ])
    assert.ok(parts[1]?.includes(words), words);
  assert.match(parts[3] ?? "", /Recovered /);
  assert.match(parts[0] ?? "", /Still happening/);
  const full = store.days;
  store.days = async (from, to) =>
    (await full(from, to)).map((day) => ({ ...day, used: { ...day.used, count: 0, cases: [] } }));
  await go("#activity?show=highlights");
  assert.deepEqual(headings(), ["Trouble", "What to look at", "Recovered"]);
});

test("Activity groups keep older trouble and concerns visible while paging citations", async () => {
  const store = await serve("much", "UTC");
  const days = store.days;
  const start = new Date(Date.now() - 5 * 86400000).toISOString();
  store.days = async (from, to) =>
    (await days(from, to)).map((day) => ({
      ...day,
      health: {
        ...day.health,
        refused: [],
        failures: [],
        outages: [{ source: "feeder", where: "server", why: "NoAnswer", count: 1, start }],
      },
    }));
  await go("#activity?show=highlights");
  const concerns = () => text("main section:nth-of-type(2)");
  document.querySelector("section:nth-of-type(2) button.more")?.click();
  const initial = concerns();
  assert.match(initial, /Decision repeated/);
  const helped = "section:last-of-type";
  const check = (count: number) => {
    assert.deepEqual(headings(), ["Trouble", "What to look at", "What helped"]);
    assert.equal([...document.querySelectorAll(helped + " .row")].length, count);
    assert.equal(concerns(), initial);
    assert.equal([...document.querySelectorAll("section:first-of-type .row")].length, 1);
    assert.match(text("section:first-of-type"), /Still happening/);
  };
  check(3);
  assert.equal(text(helped + " button.more"), "Show all (105)");
  document.querySelector(helped + " button.more")?.click();
  check(50);
  await settled();
  check(105);
  assert.equal(document.querySelector(helped + " button.more"), null);
  const data = createPageData(store);
  let before: string | undefined;
  let seen = 0;
  for (const count of [50, 100, 105]) {
    const page = await data.activity({ range: "7d", show: "highlights", before });
    seen += page.rows.filter((one) => one.kind === "used").length;
    assert.equal(seen, count);
    before = page.next;
    assert.equal(!!before, count < 105);
  }
});

test("Activity evidence opens the cited decision and the message about another session", async () => {
  const store = await serve("some");
  const { rows } = await createPageData(store).activity({ range: "7d", show: "all" });
  await go("#activity?show=highlights");
  for (const kind of ["used", "crossed"]) {
    const one = rows.find((row) => row.kind === kind && !row.unsure);
    assert.ok(one?.session);
    const selector = `main button[data-key="${one.id}"]`;
    assert.equal(text(selector + " strong"), one.session + (kind === "used" ? " " : " · "));
    assert.equal(document.querySelector(selector + " time")?.getAttribute("datetime"), one.at);
    document.querySelector(selector)?.click();
    await settled();
    if (kind === "used") assert.equal(text(selector + " + .open .owner"), "“yes, cents”");
    else {
      assert.equal(text(selector + " + .item .q h1"), "First view");
      assert.equal(text(selector + " + .item .q strong"), "pier");
    }
  }
});

test("Everything opens the full log including plain deliveries", async () => {
  await serve("much");
  await go("#activity?show=highlights");
  assert.equal([...document.querySelectorAll("h1")].length, 1);
  assert.equal(text("#title"), "Activity");
  assert.doesNotMatch(text("main"), /Told [0-9]/);
  assert.equal([...document.querySelectorAll("section:nth-of-type(3) .row")].length, 3);
  assert.equal(text("main > a:last-child"), "Everything");
  const href = document.querySelector("main > a:last-child")?.getAttribute("href");
  assert.ok(href);
  await go(href);
  assert.equal([...document.querySelectorAll("h1")].length, 1);
  assert.equal(
    document.querySelector("#title a")?.getAttribute("href"),
    "#activity?show=highlights",
  );
  assert.match(text("main"), /Told 1 decision/);
});

test("Uncertain cases say what the judges couldn’t tell without adding a number", async () => {
  const store = await serve("some");
  await go("#activity?show=highlights");
  document.querySelector("section:nth-of-type(2) button.more")?.click();
  const sentence = text(".weekly");
  assert.match(
    text("main section:nth-of-type(2)"),
    /The judges couldn’t tell whether this session worked on another session’s task/,
  );
  const days = store.days;
  store.days = async (from, to) =>
    (await days(from, to)).map((day) => ({
      ...day,
      othersWork: { ...day.othersWork, unsure: [] },
    }));
  await go("#activity?show=highlights");
  document.querySelector("section:nth-of-type(2) button.more")?.click();
  assert.doesNotMatch(text("main"), /judges/);
  assert.equal(text(".weekly"), sentence);
});

test("Activity trend opens from the sentence with a point per day", async () => {
  await serve("some");
  await go("#activity?show=highlights");
  assert.ok(text("details > summary .weekly").includes("last 7 days"));
  assert.equal([...document.querySelectorAll("details .chart tr")].length, 7);
  assert.doesNotMatch(text("main"), /Reminders used/);
});

test("Activity states for an empty week and too few messages omit comparisons", async () => {
  await serve("none");
  await go("#activity?show=highlights");
  const little = "Too few messages in the last 7 days to say how often you repeated a decision.";
  assert.equal(text(".weekly"), little);
  assert.deepEqual(headings(), []);
  assert.equal(text("main .empty"), "No highlights this week");
  const store = await serve("some");
  const days = store.days;
  store.days = async (from, to) => (await days(from, to)).slice(-1);
  await go("#activity?show=highlights");
  assert.equal(text(".weekly"), little);
  assert.doesNotMatch(text("main"), /before you had the memory/);
  assert.ok(headings().includes("What helped"));
});

/** One exchange through the same record, handlers and view as the sample page. */
async function exchange(
  words: string,
  answering: string,
  sentence = "**Keep** the [dock](https://bay.example/)",
) {
  const { record } = await serve("none");
  const saidAt = new Date().toISOString();
  await record.add({
    kind: "message",
    id: "question",
    session: "bay",
    project: "bay",
    saidAt,
    text: words,
    answering,
  });
  await record.add({
    kind: "decision",
    id: "reply",
    message: "question",
    saidAt,
    text: sentence,
    words,
    lasts: "standing",
    holdsBack: false,
    applies: ["bay"],
    does: [],
  });
  await go("#decisions");
  document.querySelector('[data-key="list-reply"]')?.click();
  await settled();
}

test("formatting in both halves of an exchange and words alone in the row", async () => {
  const markdown =
    "# Tide\n\n**High** and *low*\n\nUse `depth`\n\n1. Wait\n2. Sail\n\n- Dock\n\n```js\nsail()\n```\n\n|From|To|\n|---|---|\n|A|B|";
  await exchange(markdown, markdown);
  assert.equal(text(".dec .t"), "Keep the dock");
  for (const [selector, expected] of Object.entries({
    h1: "Tide",
    strong: "High",
    em: "low",
    "p code": "depth",
    "ol li": "Wait",
    "ul li": "Dock",
    "pre code": "sail()",
    th: "From",
    td: "A",
  })) {
    for (const index of [1, 2])
      assert.equal(text(`.open dd:nth-of-type(${index}) ${selector}`), expected, selector);
  }
});

test("destinations must be absolute HTTP or HTTPS and labels stay visible", async () => {
  await exchange(
    "[one](https://bay.example/a) [two](http://bay.example/b)",
    "[mail](mailto:a) [disk](file:///x) [local](/x) [data](data:,x) [other](//bay.example)",
  );
  assert.deepEqual(
    [...document.querySelectorAll(".open a")].map((a) => [a.textContent, a.getAttribute("href")]),
    [
      ["one", "https://bay.example/a"],
      ["two", "http://bay.example/b"],
    ],
  );
  assert.equal(text(".open dd"), "one two");
  assert.equal(text(".open dd:nth-of-type(2)"), "mail disk local data other");
});

test("HTML, event attributes, images and script links are inert", async () => {
  const html = '<script>alert(1)</script>\n<img src=x onerror="alert(2)">';
  await exchange(html, "![chart](https://bay.example/chart) [run](javascript:alert(3))");
  assert.equal(text(".open dd"), html);
  assert.equal(text(".open dd:nth-of-type(2)"), "chart run");
  assert.equal(
    document.querySelector(".open script, .open img, .open [onerror], .open a") === null,
    true,
  );
});

test("plain quotes and unfinished markers keep every character", async () => {
  await exchange("Use  two\nlines & <3", "**");
  assert.equal(text(".open dd"), "“Use  two\nlines & <3”");
  assert.equal(text(".open dd:nth-of-type(2)"), "“**”");
});

test("unfinished fences and empty list markers remain visible", async () => {
  await exchange("```js\nlet dock", "*");
  assert.equal(text(".open dd"), "```js\nlet dock");
  assert.equal(text(".open dd:nth-of-type(2)"), "*");
});

test("short dashes below words stay literal", async () => {
  await exchange("Take the pier map\n-", "Use the pier map\n-- \nsent from my phone");
  assert.equal(text(".open dd"), "Take the pier map\n-");
  assert.equal(text(".open dd:nth-of-type(2)"), "Use the pier map\n-- \nsent from my phone");
});

test("punctuation escapes in ordinary speech keep their backslashes", async () => {
  const pattern = String.raw`Match \d+\.\d+ in C:\harbor\_maps`;
  await exchange(pattern, "map");
  assert.equal(text(".open dd"), `“${pattern}”`);
});

test("unused definitions and undescribed images remain visible", async () => {
  const image = "![](https://bay.example/map)";
  await exchange("[harbor]: closed", image, "[1]: https://bay.example/x");
  assert.equal(text(".dec .t"), "[1]: https://bay.example/x");
  assert.equal(text(".open dd"), "[harbor]: closed");
  assert.equal(text(".open dd:nth-of-type(2)"), image);
  assert.equal(document.querySelector(".open img") === null, true);
  await exchange("[map][pier]\n\n[pier]: https://bay.example/x\n[1]: https://bay.example/x", "map");
  assert.equal(text(".open dd a"), "map");
  assert.equal(text(".open dd"), "map[1]: https://bay.example/x");
});

test("evidence previews show the words of the session answer", async () => {
  const { record } = await serve("none");
  const answering = "**Done**, see [the map](https://bay.example/map)";
  for (const item of [
    // This id is sampled for Review in the page fixture.
    ...said("prices-1", 1, { text: "dock", lasts: "until", until: "the pier opens" }),
    ...said("next", 2, {}, { answering }),
    shown("prices-1", "next", "happened", "due"),
  ])
    await record.add(item);
  await go("#decisions");
  document.querySelector('[data-key="list-prices-1"]')?.click();
  await settled();
  assert.ok(text(".open").includes("“Done, see the map”"));
  assert.ok(text(".open").includes("Due"));
});

test("task markers distinguish completed and outstanding items", async () => {
  await exchange("- [x] Ship\n- [ ] Verify", "map");
  assert.deepEqual(
    [...document.querySelectorAll(".open li")].map((li) => li.textContent),
    ["[x] Ship", "[ ] Verify"],
  );
});

test("only ongoing failures appear on the overview, with times and advice in activity", async () => {
  const store = await serve("some", "UTC");
  const days = store.days;
  const start = new Date().toISOString();
  store.days = async (from, to) =>
    (await days(from, to)).map((day) => ({
      ...day,
      health: {
        ...day.health,
        refused: [],
        failures: [],
        outages: [
          { source: "feeder", where: "server", why: "NoAnswer", count: 3, start, end: start },
          { source: "feeder", where: "dream", why: "SetupError, status 402", count: 1, start },
        ],
      },
    }));
  await go("#overview");
  assert.ok(text("main").includes("Add credit to the provider account."));
  assert.ok(!text("main").includes("could not reach the server"));
  await go("#activity?show=errors");
  assert.ok(text("main").includes("This computer could not reach the server."));
  assert.ok(text("main").includes("Recovered "));
  assert.ok(text("main").includes("Still happening."));
  assert.ok(!text("main").includes("SetupError"));
  assert.equal(document.querySelector("main .row time")?.getAttribute("datetime"), start);
});

test("a refused note offers a check without promising a retry", async () => {
  const store = await serve("some", "UTC");
  const days = store.days;
  store.days = async (from, to) =>
    (await days(from, to)).map((day) => ({
      ...day,
      health: { ...day.health, refused: ["note-one"] },
    }));
  await go("#activity?show=errors");
  assert.ok(
    text("main").includes(
      "The memory could not save an item. Check whether it was saved before trying again.",
    ),
  );
  assert.ok(!text("main").includes("It will try again."));
});

test("Undo after a changed retry leaves no correction even if a response was lost", async () => {
  for (const failure of ["loses answers", "gone"] as const) {
    const store = await serve("some");
    await go("#today");
    network = failure;
    button(document.querySelector(".answers") ?? undefined, "left").click();
    await settled();
    assert.match(text(".review"), /Not saved/);
    network = "works";
    button(document.querySelector(".answers") ?? undefined, "right").click();
    await settled();
    const data = createPageData(store);
    assert.equal((await data.decision({ id: "d4" }))?.correction?.says, "still true");
    button(document.querySelector(".after") ?? undefined, "undo").click();
    await settled();
    assert.equal((await data.decision({ id: "d4" }))?.correction, undefined);
  }
});

test("timed decision row and details distinguish expiry from an earlier ending", async () => {
  const store = await serve("some", "America/Los_Angeles");
  const limit = {
    lasts: "until",
    until: "a few hours",
    untilAt: "2021-01-01T18:40:00.000Z",
    saidAt: "2021-01-01T07:30:00.000Z",
  } as const;
  for (const item of [
    ...said("ferry", 1, limit, { saidAt: limit.saidAt }),
    ...said("berth", 1, limit, { saidAt: limit.saidAt }),
    ...said(
      "lift",
      2,
      {
        text: "Open the berth",
        lasts: "once",
        saidAt: "2021-01-01T17:00:00.000Z",
        ...does("ends", "berth", "yes"),
      },
      { saidAt: "2021-01-01T17:00:00.000Z" },
    ),
    ...said("boat", 1, limit, { saidAt: limit.saidAt }),
    tap("boat", "outdated", 2, { saidAt: "2021-01-01T16:00:00.000Z" }),
    ...said("tide", 1, { lasts: "until", until: "the ferry arrives" }),
  ])
    await store.record.add(item);
  await go("#decisions?list=all");
  const deadline = "Jan 1, 2021, 10:40 AM PST";
  assert.ok(text('[data-key="list-ferry"]').includes(`Until ${deadline}`));
  await inspect("ferry");
  const field = (name: string) => {
    const labels = [...document.querySelectorAll(".open dt")].map((node) => node.textContent);
    return [...document.querySelectorAll(".open dd")][labels.indexOf(name)]?.textContent;
  };
  assert.equal(field("Said at"), "Dec 31, 2020, 11:30 PM PST");
  assert.equal(field("Lasts"), `Until ${deadline}`);
  assert.equal(field("Ended"), `${deadline} · Time limit reached`);
  await inspect("boat");
  assert.equal(field("Ended"), "Jan 1, 2021, 8:00 AM PST · You marked it over");
  await inspect("berth");
  assert.equal(field("Ended"), "Jan 1, 2021, 9:00 AM PST · Open the berth");
  await inspect("tide");
  assert.equal(field("Lasts"), "Until the ferry arrives");
});

test("renewed hold drops the past deadline from the row and details", async () => {
  const { record } = await serve("some", "America/Los_Angeles");
  for (const item of [
    ...said("dock", 1, { lasts: "until", until: "two hours", untilAt: "2031-04-01T11:00:00.000Z" }),
    tap("dock", "still true", 2),
  ])
    await record.add(item);
  await go("#decisions?list=all");
  const row = text('[data-key="list-dock"]');
  assert.ok(row.includes("dock"));
  assert.doesNotMatch(row, /Until/);
  await inspect("dock");
  assert.match(text(".open"), /In force/);
  assert.match(text(".open"), /Until two hours/);
});

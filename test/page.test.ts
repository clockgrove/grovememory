import assert from "node:assert/strict";
import { test } from "node:test";
import { createPage, PAGE_FILES } from "../src/page.ts";
import { createPageData, linkToGitHub, MEASURES, RANGES } from "../src/page-data.ts";
import { readPageFiles } from "../src/page-files.ts";
import { serveMadeUp } from "../src/page-local.ts";
import { madeUp } from "../src/page-made-up.ts";

const AT = "https://memory.example";
/** A tap has the real time, and comes after all that was said. */
const NOW = new Date();
const files = await readPageFiles();
const owner = async () => ({ owner: true }) as const;

const start = async (kind: Parameters<typeof madeUp>[0] = "some") => {
  const store = { ...(await madeUp(kind, NOW)), now: () => NOW };
  const data = createPageData(store);
  const page = createPage({ data: () => data, files, identify: owner });
  return { store, data, page };
};
const post = (name: string, sent: unknown, headers = {}) =>
  new Request(`${AT}/page/${name}`, {
    ...{ method: "POST", body: JSON.stringify(sent) },
    headers: { origin: AT, "content-type": "application/json", ...headers },
  });
const tap = { id: "tap-1", decision: "d8", says: "outdated", sampled: false };

test("without an identity nothing is said about the content, and nothing is saved", async () => {
  const { store, data } = await start();
  const fails = async () => {
    throw new Error("The keys could not be read.");
  };
  for (const identify of [undefined, async () => undefined, fails]) {
    const page = createPage({ data: () => data, files, ...(identify && { identify }) });
    const front = await page(new Request(`${AT}/`));
    assert.equal(front.status, 401);
    assert.equal((await front.text()).replace(/<[^>]*>/g, ""), "Sign inSign in");
    const names = ["overview", "decisions", "decision?id=d8", "activity", "settings", "nothing"];
    const requests = [
      ...[...names, ...Object.keys(PAGE_FILES)].map((name) => new Request(`${AT}/page/${name}`)),
      ...[post("tap", tap), post("off", { off: true }), post("undo", { id: "tap-1" })],
    ];
    // One that is there and one that is not get the same answer.
    for (const request of requests) {
      const answer = await page(request);
      assert.deepEqual([answer.status, await answer.text()], [401, ""], request.url);
    }
  }
  assert.equal(await store.record.get("tap-1"), undefined);
  assert.equal(await store.isOn(), true);
});

test("another site cannot make the owner's browser send a tap", async () => {
  const { store, page } = await start();
  const statuses = [
    await page(post("tap", tap, { origin: "https://other.example" })),
    await page(new Request(`${AT}/page/tap`, { method: "POST", body: JSON.stringify(tap) })),
    await page(post("tap", tap, { "content-type": "text/plain" })),
    await page(post("tap", { ...tap, says: "gone" })),
    await page(post("tap", { ...tap, decision: "none-such" })),
  ].map(({ status }) => status);
  assert.deepEqual(statuses, [403, 403, 415, 400, 404]);
  assert.equal(await store.record.get("tap-1"), undefined);
});

test("a tap sent twice is one correction, and undo takes it back", async () => {
  const { store, data, page } = await start();
  const correction = async () => (await data.decision({ id: "d8" }))?.correction?.says;
  assert.equal((await page(post("tap", tap))).status, 200);
  assert.equal((await page(post("tap", tap))).status, 200);
  const saved = (await store.record.items()).filter(({ kind }) => kind === "correction");
  assert.equal(saved.length, 1);
  assert.equal(await correction(), "outdated");
  // Its id with another answer is not that tap again.
  assert.equal((await page(post("tap", { ...tap, says: "wrong" }))).status, 409);
  assert.equal((await page(post("undo", { id: "tap-1" }))).status, 200);
  assert.equal(await correction(), undefined);
});

test("one that was corrected waits no more, and stays in reach of undo", async () => {
  const { store, data, page } = await start("much");
  // One that was drawn holds as before once it is kept, so only the tap takes it off the list.
  const drawn = (await data.decisions()).review.find(
    ({ sampled, state }) => sampled && state === "holds",
  );
  assert.ok(drawn);
  await page(post("tap", { ...tap, decision: drawn.id, says: "still true", sampled: true }));
  const saved = await store.record.get("tap-1");
  assert.ok(saved?.kind === "correction" && saved.sampled);
  const { rows, review } = await data.decisions();
  assert.ok(!review.some(({ id }) => id === drawn.id));
  assert.equal(rows.find(({ id }) => id === drawn.id)?.correction?.id, "tap-1");
});

test("one that was kept is asked about again when days pass without a sign", async () => {
  const { store, page } = await start();
  await page(post("tap", { ...tap, decision: "d4", says: "still true" }));
  const asked = async (days: number) => {
    // The tap has the time it was made, whatever time the data is of.
    const now = () => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const { review } = await createPageData({ ...store, now }).decisions();
    return review.some(({ id, correction }) => id === "d4" && !correction);
  };
  assert.deepEqual([await asked(1), await asked(5)], [false, true]);
});

test("each number is the length of the list it opens, over all its pages", async () => {
  const { data } = await start("much");
  for (const range of RANGES) {
    const { measures } = await data.overview({ range });
    for (const show of MEASURES) {
      const [seen, open] = [new Set<string>(), new Set<string>()];
      let parts: number[];
      let unsure: number;
      let before: string | undefined;
      do {
        const asked = { range, show, ...(before && { before }) };
        const { rows, next, split, judges } = await data.activity(asked);
        for (const { id, kind, unsure } of rows) {
          assert.ok(!seen.has(id) && !open.has(id), `${id} came twice.`);
          assert.equal(kind, show);
          (unsure ? open : seen).add(id);
        }
        before = next;
        parts = Object.values(split ?? {});
        unsure = judges?.unsure ?? 0;
      } while (before);
      assert.equal(seen.size, measures[show].count, `${show}, ${range}`);
      // What the judges could not tell is listed and in no number.
      assert.equal(open.size, unsure);
      if (show === "repeated")
        assert.equal(
          parts.reduce((a, b) => a + b, 0),
          seen.size,
        );
    }
  }
});

test("one that is due is marked, and waits for a word only if it was drawn", async () => {
  const { store, data } = await start();
  const items = await store.record.items();
  // The same again under an id that is not drawn.
  for (const item of items) {
    if (item.id === "prices-1") await store.record.add({ ...item, id: "prices-2" });
    if (item.kind !== "evidence") continue;
    const shows = item.shows.map((show) => ({ ...show, decision: "prices-2" }));
    await store.record.add({ ...item, id: "shown-again", shows });
  }
  const { rows, review } = await data.decisions();
  const due = (all: typeof rows) => all.filter((row) => row.due).map(({ id }) => id);
  assert.deepEqual(due(rows).sort(), ["prices-1", "prices-2"]);
  assert.deepEqual(due(review), ["prices-1"]);
  assert.equal(rows.find((row) => row.due)?.due?.whose, "github");
});

test("a link of the record is given only when it leads to GitHub", () => {
  const good = "https://github.com/example/harbor/pull/12";
  assert.equal(linkToGitHub(good), good);
  for (const bad of [
    ...["http://github.com/a", "https://github.com.other.example/a", "javascript:alert(1)"],
    ...["https://github.com@other.example/a", "https://a:b@github.com/a", "//github.com/a", ""],
  ])
    assert.equal(linkToGitHub(bad), undefined, bad);
});

test("the ranges are calendar days of the owner's zone, also around a day of 25 hours", async () => {
  // Half past eleven in the evening of 2 November, when the clocks went back. In UTC it is the 3rd.
  const now = new Date("2031-11-03T04:30:00.000Z");
  const store = { ...(await madeUp("some", now, "America/New_York")), now: () => now };
  const data = createPageData(store);
  const { timeZone, trend } = await data.overview({ range: "2d" });
  assert.equal(timeZone, "America/New_York");
  assert.deepEqual(
    trend.map(({ day }) => day),
    ["2031-11-01", "2031-11-02"],
  );
  // What is known of a day only stands at that day's end, however late it was summed up.
  const [first] = await store.days("2031-11-01", "2031-11-01");
  assert.ok(first);
  const failures = [{ step: "read", error: "none", count: 1 }] as never;
  const late = { ...first, madeAt: now.toISOString(), health: { ...first.health, failures } };
  const only = createPageData({ ...store, days: async () => [late] });
  const { rows } = await only.activity({ range: "2d", show: "all" });
  assert.equal(rows.find((row) => row.wholeDay)?.at, "2031-11-02T03:59:59.999Z");
});

test("health says when nothing comes in, when something waits long, and when there is nothing", async () => {
  const state = async (kind: Parameters<typeof madeUp>[0], later = 0) => {
    const now = () => new Date(NOW.getTime() + later);
    const data = createPageData({ ...(await madeUp(kind, NOW)), now });
    return (await data.settings()).health.state;
  };
  assert.equal(await state("some"), "running");
  assert.equal(await state("some", 3 * 60 * 60 * 1000), "silent");
  assert.equal(await state("none"), "empty");
  // The hook and the tools are at work without the feeder too.
  const alone = { ...(await madeUp("some", NOW)), now: () => NOW, heard: async () => undefined };
  assert.equal((await createPageData(alone).settings()).health.state, "silent");
  const { store } = await start("stale");
  const heard = async () => NOW.toISOString();
  const waits = await createPageData({ ...store, heard }).settings();
  assert.equal(waits.health.state, "behind");
  assert.equal(waits.health.waiting?.count, 39);
});

test("the page loads nothing from another host, and lets no text be read as markup", async () => {
  const { page } = await start();
  const answer = await page(new Request(`${AT}/`));
  const policy = answer.headers.get("content-security-policy") ?? "";
  for (const rule of ["default-src 'none'", "script-src 'self'", "trusted-types 'none'"])
    assert.ok(policy.includes(rule), rule);
  assert.ok(policy.includes("require-trusted-types-for 'script'"));
  for (const [name, file] of Object.entries(files)) {
    if (/\.(woff2|png|webp)$/.test(name)) continue;
    let source = new TextDecoder().decode(file as Uint8Array);
    if (name === "marked.js") {
      // Only Marked's copyright header and its error message name the project.
      source = source
        .replace("\n * https://github.com/markedjs/marked\n */", "")
        .replace("Please report this to https://github.com/markedjs/marked.`", "");
    }
    for (const [url] of source.matchAll(/https?:\/\/[^"\s]+/g))
      assert.equal(url, "http://www.w3.org/2000/svg", name);
  }
});

test("the local command answers to this machine's own address alone", async () => {
  const { url, stop } = await serveMadeUp();
  try {
    assert.equal(new URL(url).hostname, "127.0.0.1");
    assert.equal((await fetch(`${url}/page/overview`)).status, 200);
    // As when another site gives its own name this machine's address.
    const { request } = await import("node:http");
    const status = await new Promise((resolve, reject) => {
      const headers = { host: `other.example:${new URL(url).port}` };
      request(`${url}/page/overview`, { headers }, ({ statusCode, resume }) => {
        resolve(statusCode);
        void resume;
      })
        .on("error", reject)
        .end();
    });
    assert.equal(status, 401);
  } finally {
    await stop();
  }
});

test("the owner is asked only about decisions that hold", async () => {
  const store = await madeUp("none", NOW);
  const data = createPageData({ ...store, now: () => NOW });
  const { record } = store;
  // Both ids are drawn.
  for (const [id, lasts] of [
    ["prices-1", "standing"],
    ["paint-4", "once"],
  ] as const) {
    const saidAt = NOW.toISOString();
    const words = "Open the pier";
    await record.add({ kind: "message", id: `${id}-m`, session: "bay", saidAt, text: words });
    const decided = { words, lasts, holdsBack: false, applies: ["bay"], does: [] };
    await record.add({ kind: "decision", id, message: `${id}-m`, saidAt, text: words, ...decided });
  }
  const { review } = await data.overview({ range: "7d" });
  assert.deepEqual(
    review.map(({ id }) => id),
    ["prices-1"],
  );
});

test("Today shows the review context, current outages and only today's counts", async () => {
  const { data } = await start();
  const { review, ongoing, today } = await data.overview({ range: "7d" });
  assert.deepEqual(
    review.map(({ id, askFirst, sampled }) => [id, askFirst, sampled]),
    [
      ["d4", true, false],
      ["d1", false, false],
      ["prices-1", false, true],
    ],
  );
  assert.equal(
    review[0]?.answering,
    "Should I **publish** the harbor site?\n\nThe *price list* is ready.",
  );
  assert.equal(review[1]?.doubt, "whether a later decision replaced this one");
  assert.deepEqual(
    ongoing.map(({ failure }) => failure?.where),
    ["decisions"],
  );
  const { rows } = await data.activity({ range: "7d", show: "errors" });
  assert.ok(rows.some(({ failure }) => failure?.where === "server" && failure.end));
  assert.deepEqual(today, { messages: 40, reminders: 7 });
  const stale = await start("stale");
  assert.equal((await stale.data.overview({ range: "7d" })).today, undefined);
});

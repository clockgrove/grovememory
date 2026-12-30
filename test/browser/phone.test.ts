import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import { until } from "./until.ts";
import type { Activity, Overview } from "../../src/page-data.ts";

async function phone(t: TestContext, options: Parameters<typeof serveMadeUp>[0] = {}) {
  const server = await serveMadeUp(options);
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 664 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(4000);
  return { page, url: server.url };
}

test("fit the largest whole decision before fading the exchange", async (t) => {
  const { page, url } = await phone(t, { data: "much" });
  const short =
    "The harbor map opens at the nearest old pier and shows the next two departures for each ferry. When a crossing is cancelled, keep its time on the map.";
  // The page reads again after each answer, so a card keeps its text by its id.
  let cards: Overview["review"] | undefined;
  await page.route("**/page/overview?*", async (route) => {
    const response = await route.fetch();
    const data: Overview = await response.json();
    data.ongoing = [];
    if (!cards) {
      const [first, second] = data.review.filter(
        (one) => !one.sentence.startsWith("The tide table shows"),
      );
      const tide = data.review.find((one) => one.sentence.startsWith("The tide table shows"));
      assert.ok(first && second && tide);
      cards = [
        { ...first, sentence: short + " Post a new sailing time when a boat is available." },
        { ...second, sentence: short, words: tide.words, answering: tide.answering },
        tide,
      ];
    }
    data.review = cards.flatMap((card) => {
      const now = data.review.find((one) => one.id === card.id);
      return now
        ? [{ ...now, ...card, ...(now.correction && { correction: now.correction }) }]
        : [];
    });
    await route.fulfill({ response, json: data });
  });
  await page.goto(url);
  for (const [width, height, length] of [
    [390, 664, 200],
    [360, 560, 150],
  ] as const) {
    await page.setViewportSize({ width, height });
    await until(page, `document.querySelector("#decision")?.innerText.length === ${length}`);
    await page.evaluate("document.fonts.ready");
    await page.evaluate(
      "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))",
    );
    const layout = (await page.evaluate(`(() => {
      const title=document.querySelector("#decision"),copy=title.parentElement;
      const room=copy.getBoundingClientRect();
      const size=parseFloat(getComputedStyle(title).fontSize);
      const bottom=title.getBoundingClientRect().bottom;
      const fade=parseFloat(getComputedStyle(copy).getPropertyValue("--fade"));
      const gap=document.querySelector(".origin").getBoundingClientRect().top-room.bottom;
      const masked=getComputedStyle(copy).maskImage.includes("linear-gradient");
      title.style.fontSize=size+1+"px";
      const larger=title.getBoundingClientRect().bottom;
      title.style.fontSize=size+"px";
      return {size,bottom,edge:room.bottom,fade,gap,masked,larger,overflow:copy.scrollHeight>copy.clientHeight};
    })()`)) as {
      size: number;
      bottom: number;
      edge: number;
      fade: number;
      gap: number;
      masked: boolean;
      larger: number;
      overflow: boolean;
    };
    assert.ok(Number.isInteger(layout.size) && layout.size >= 19 && layout.size <= 29);
    assert.ok(layout.bottom <= layout.edge - layout.fade, JSON.stringify(layout));
    assert.ok(layout.size === 29 || layout.larger > layout.edge);
    assert.ok(layout.gap >= 0 && layout.gap <= 12);
    assert.ok(layout.overflow && layout.masked);
    await page.keyboard.press("ArrowRight");
    await page.getByText("Saved", { exact: true }).waitFor();
  }
  const title = page.locator("#decision");
  await title.getByText(/^The tide table .*nothing else\.$/).waitFor();
  const full = await title.innerText();
  await until(
    page,
    `(() => {
    const title=document.querySelector("#decision");
    return getComputedStyle(title).fontSize==="19px" &&
      title.offsetHeight>title.parentElement.clientHeight &&
      getComputedStyle(title.parentElement).maskImage.includes("linear-gradient");
  })()`,
  );
  await page.locator(".answering").tap();
  assert.equal(await page.locator("dialog[open] h2").innerText(), full);
});

test("controls reserve two rows without moving the card", async (t) => {
  const { page, url } = await phone(t);
  await page.goto(url);
  const card = page.locator(".card");
  const first = await card.boundingBox();
  await page.keyboard.press("ArrowLeft");
  await page.getByText("Saved", { exact: true }).waitFor();
  assert.deepEqual(await card.boundingBox(), first);
  const buttons = await page.locator(".after button").all();
  const boxes = await Promise.all(buttons.map((button) => button.boundingBox()));
  assert.deepEqual(
    boxes.map((box) => box?.height),
    [44, 44, 44, 44],
  );
  const [undo, reason] = boxes;
  assert.ok(undo && reason);
  assert.equal(reason.y - undo.y - undo.height, 8);
});

test("prompts fit one line with the explanation in the sheet", async (t) => {
  const { page, url } = await phone(t);
  await page.setViewportSize({ width: 360, height: 560 });
  await page.goto(url);
  for (const [prompt, why] of [
    ["Sessions are waiting on this", "Sessions are holding back until you confirm this."],
    [
      "Readers were unsure",
      "The readers couldn’t tell whether a later decision replaced this one.",
    ],
    ["Spot check", "Drawn at random to see how often the memory is right."],
  ] as const) {
    const label = page.locator("#why");
    await label.getByText(prompt, { exact: true }).waitFor();
    assert.ok(
      await label.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.offsetHeight ===
            Math.round(parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).lineHeight)),
      ),
    );
    await page.locator(".answering").tap();
    await page.locator("dialog").getByText(why, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    await page.keyboard.press("ArrowRight");
    await page.getByText("Saved", { exact: true }).waitFor();
  }
});

test("failure occupies the saved receipt below the answers", async (t) => {
  const { page, url } = await phone(t, { fail: true });
  await page.goto(url);
  const answers = page.locator(".answers");
  const box = await answers.boundingBox();
  await page.keyboard.press("ArrowLeft");
  const alert = page.getByRole("alert");
  assert.equal(await alert.innerText(), "Not saved. Please try again.");
  assert.deepEqual(await answers.boundingBox(), box);
  const receipt = await page.locator(".receipt").boundingBox();
  assert.ok(box && receipt);
  assert.equal(receipt.y, box.y + box.height + 8);
  assert.equal(await page.locator(".receipt [role=alert]").count(), 1);
});

test("failure on a late save keeps the previous card’s status through a failed Undo", async (t) => {
  const { page, url } = await phone(t);
  await page.setViewportSize({ width: 360, height: 560 });
  const gate = Promise.withResolvers<void>();
  await page.route(
    "**/page/tap",
    async (route) => {
      await gate.promise;
      await route.abort();
    },
    { times: 1 },
  );
  await page.route("**/page/undo", (route) => route.abort());
  await page.goto(url);
  const receipt = page.locator(".receipt");
  try {
    await page.locator(".answers").waitFor();
    await page.keyboard.press("ArrowLeft");
    await receipt.getByText("Saving…").waitFor();
    await page.keyboard.press("ArrowLeft");
    await receipt.getByText("Saved", { exact: true }).waitFor();
  } finally {
    gate.resolve();
  }
  const alert = receipt.getByRole("alert");
  assert.equal(await alert.innerText(), "Not saved. Please try again.");
  assert.match(await receipt.innerText(), /Previous card: Saved/);
  await receipt.getByRole("button", { name: "Undo" }).click();
  const status = receipt.getByText("Previous card: Not undone");
  await status.waitFor();
  assert.equal(await alert.innerText(), "Not saved. Please try again.");
  const row = await receipt.boundingBox();
  const first = await alert.boundingBox();
  const second = await status.boundingBox();
  assert.ok(row && first && second);
  assert.ok(row.y <= first.y && first.y + first.height <= second.y);
  assert.ok(second.y + second.height <= row.y + 44);
});

test("groups put unresolved trouble first and show all independently", async (t) => {
  const { page, url } = await phone(t, { data: "much" });
  const response = page.waitForResponse((r) => r.url().includes("/page/activity?"));
  await page.goto(url + "#activity?show=highlights");
  const data: Activity = await (await response).json();
  const groups = page.locator("main section");
  await groups.first().waitFor();
  assert.deepEqual(await groups.locator("h2").allTextContents(), [
    "Trouble",
    "What to look at",
    "What helped",
    "Recovered",
  ]);
  const expected = [
    data.rows.filter((r) => ["failed", "refused"].includes(r.kind) && !r.failure?.end),
    data.rows.filter((r) => !["failed", "refused", "used"].includes(r.kind)),
    data.rows.filter((r) => r.kind === "used"),
    data.rows.filter((r) => r.failure?.end),
  ];
  for (const [i, rows] of expected.entries()) {
    const group = groups.nth(i);
    const entries = group.locator(".row");
    const total = i === 2 ? 105 : rows.length;
    assert.equal(await entries.count(), Math.min(3, total));
    for (const [n, row] of rows.slice(0, 3).entries()) {
      if (!row.wholeDay)
        assert.equal(await entries.nth(n).locator("time").getAttribute("datetime"), row.at);
    }
    const more = group.locator("button.more");
    if (total > 3) {
      assert.equal(await more.innerText(), `Show all (${total})`);
      await more.click();
      await more.waitFor({ state: "detached" });
      assert.equal(await entries.count(), total);
    } else assert.equal(await more.count(), 0);
  }
});

test("citations name the session and put time at the right", async (t) => {
  const { page, url } = await phone(t);
  await page.route("**/page/activity?*", async (route) => {
    const response = await route.fetch();
    const data: Activity = await response.json();
    const [message, decision] = data.rows.filter((r) => r.kind === "used");
    assert.ok(message && decision);
    message.session = decision.session = "pendulum";
    message.decisions = [];
    message.messages = [{ session: "harbor", words: "Keep the old address." }];
    await route.fulfill({ response, json: data });
  });
  await page.goto(url + "#activity?show=highlights");
  const group = page.locator("section").filter({ hasText: "What helped" });
  for (const [i, kind] of ["message", "decision"].entries()) {
    const event = group.locator(".event").nth(i);
    assert.equal(await event.locator("span").first().innerText(), `pendulum named your ${kind}`);
    const time = await event.locator("time").boundingBox();
    const line = await event.boundingBox();
    assert.ok(time && line);
    assert.equal(time.x + time.width, line.x + line.width);
    assert.ok(time.y >= line.y && time.y < line.y + 10);
  }
});

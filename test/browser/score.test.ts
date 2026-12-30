import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import type { Overview } from "../../src/page-data.ts";

test("Score on a phone shows all four states, opens evidence and tracks weeks by touch", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [data, number, band] of [
    ["score", "77", "Helping"],
    ["first", "49", "of 60 so far"],
    ["broken", "39", "Needs care"],
    ["none", "–", "No score yet"],
  ] as const) {
    const server = await serveMadeUp({ data });
    t.after(() => server.stop());
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const response = page.waitForResponse((r) => r.url().includes("/page/overview"));
    await page.goto(server.url + "/#score");
    const { score }: Overview = await (await response).json();
    await page.locator(".score").waitFor();
    const text = (selector: string) => page.locator(selector).innerText();
    assert.equal(await text("nav [aria-current=page]"), "Score");
    assert.equal(await text(".number"), number);
    assert.equal(await text(".centre b"), band);
    assert.deepEqual(await page.locator(".score-part b").allInnerTexts(), [
      "Helps",
      "Right",
      "Safe",
      "Fresh",
    ]);
    assert.equal(await page.locator(".score-hits path").count(), 4);
    assert.equal(
      await page
        .locator(".score-grow path")
        .evaluateAll((paths) => paths.every((p) => p.getAnimations().length === 0)),
      true,
    );
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.evaluate("document.fonts.ready");
        assert.equal(await page.evaluate("document.documentElement.scrollWidth"), width);
        assert.deepEqual(
          await page.evaluate(
            `[...document.querySelectorAll("nav a,.score *:not(table *)")].filter(el=>el.getBoundingClientRect().right>innerWidth+.5 || el.getBoundingClientRect().left<-.5).map(el=>el.tagName)`,
          ),
          [],
        );
        assert.equal(
          (await page.locator(".donut").boundingBox())?.width,
          Math.min(330, width - 32),
        );
        assert.equal(
          new Set(
            await page
              .locator(".track")
              .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().width)),
          ).size,
          1,
        );
      }
    }
    const count = (selector: string) => page.locator(selector).count();
    assert.equal(
      await count('.donut [stroke-dasharray="2 5"]'),
      data === "none" ? 8 : data === "first" ? 2 : 0,
    );
    assert.equal(await count(".score-hatch path"), data === "broken" ? 21 : 0);
    if (data === "none") {
      assert.equal(await count(".track.wait"), 4);
      assert.equal(await count(".score-grow path"), 0);
      assert.equal(await count(".score-history"), 0);
    }
    if (data === "first") {
      assert.equal(
        await page.locator(".score-history text:first-of-type").textContent(),
        "Out of 60",
      );
      assert.equal(await text(".score-history tbody td:first-of-type"), "49 of 60");
      assert.equal(await text(".centre span"), "Helps isn’t known yet");
      assert.equal(await text("#part-helps .what"), "11 of 20 comparisons so far");
      assert.equal(await count('.score-grow [data-part="helps"]'), 1);
      assert.equal(await page.locator("#part-helps u").evaluate((el) => el.style.width), "55%");
    }
    if (data === "broken") {
      assert.equal(await text("#env"), "Not syncing");
      assert.match(await text(".score-fix"), /Last heard/);
      assert.match(await text(".centre span"), /silent/);
      assert.match(await text(".score-fix"), /restart the memory service/);
      assert.equal(await count('.score-grow [data-part="right"]'), 7);
      assert.equal(await count('.score-grow [data-part="safe"]'), 0);
      assert.equal(await text(".change"), "Down 22 points in four weeks");
    }
    if (data === "score") {
      assert.ok(score?.range);
      assert.equal(await text(".centre span"), `likely ${score.range.low} to ${score.range.high}`);
      assert.equal(await text(".change"), "Up 16 points in four weeks");
      assert.equal(await count(".score-grow path"), 28);
      assert.deepEqual(
        await page
          .locator(".track u")
          .evaluateAll((bars) =>
            bars.map((el) =>
              Math.round(
                (el.getBoundingClientRect().width * 100) /
                  el.parentElement.getBoundingClientRect().width,
              ),
            ),
          ),
        [70, 80, 85, 80],
      );
      assert.equal(
        await page
          .locator("#part-helps i")
          .evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).backgroundColor),
        "rgb(76, 176, 104)",
      );
      assert.equal(await count(".score-history polygon"), 11);
      assert.equal(await count(".score-history tbody tr"), 12);
      assert.deepEqual(
        await page
          .locator(".score-history text")
          .allTextContents()
          .then((a) => a.slice(0, 4)),
        ["Strong", "Helping", "Unproven", "Needs care"],
      );
      assert.equal(await text(".score-history tbody tr:nth-child(8) td:last-child"), score.shownOn);
      assert.equal(
        await text(".score-history tbody tr:last-child td:nth-child(3)"),
        `${score.range.low} to ${score.range.high}`,
      );
      const chart = page.locator(".score-history svg");
      await chart.scrollIntoViewIfNeeded();
      const box = await chart.boundingBox();
      assert.ok(box);
      const touch = await page.context().newCDPSession(page);
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: box.x + (box.width * 82) / 320, y: box.y + 60 }],
      });
      const tip = page.locator(".score-tip");
      await tip.waitFor();
      assert.match(await tip.innerText(), /52 of 100/);
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.evaluate("scrollTo(0,0)");
      const ring = await page.locator(".donut").boundingBox();
      assert.ok(ring);
      await page.touchscreen.tap(ring.x + ring.width * 0.88, ring.y + ring.height * 0.5);
      await page.locator("#why-helps").waitFor();
      assert.equal(await count("#why-helps .score-case"), 3);
      await page.locator("#part-right").tap();
      assert.equal(await page.locator("#part-helps").getAttribute("aria-expanded"), "false");
      assert.match(await text("#why-right"), /Random spot checks/);
      assert.match(await text("#why-right .raise"), /Answer spot checks/);
      assert.equal(await count("#why-right .score-case b"), 0);
      const example = page.locator("#why-right .score-case").first();
      assert.match(await example.innerText(), /<b>blue<\/b>/);
      await example.tap();
      await page.locator("dialog[open]").waitFor();
      assert.match(await text("dialog[open]"), /pier 16/);
    }
    if (data === "broken") {
      await page.getByRole("link", { name: "Open Activity" }).click();
      const trouble = page.getByRole("button", { name: "Trouble", exact: true });
      await trouble.waitFor();
      assert.equal(await trouble.getAttribute("aria-pressed"), "true");
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

async function openRight(t: import("node:test").TestContext) {
  const server = await serveMadeUp({ data: "score" });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "no-preference" });
  page.setDefaultTimeout(5000);
  await page.goto(server.url + "/#score");
  await page.locator("#part-right").click();
  const example = page.locator("#why-right .score-case").first();
  await example.click();
  await page.locator("dialog[open]").waitFor();
  return { page, example };
}

test("Score updates a saved decision and its controls", async (t) => {
  const { page } = await openRight(t);
  const sheet = page.getByRole("dialog");
  const state = sheet.locator('dt:text-is("State") + dd');
  assert.equal(await state.innerText(), "Ended");
  await sheet.getByText("It holds again", { exact: true }).click();
  await sheet.locator(".choices").getByText("Edit", { exact: true }).waitFor();
  assert.equal(await state.innerText(), "In force");
  await sheet.getByRole("button", { name: "Undo In force" }).click();
  await sheet.getByText("It holds again", { exact: true }).waitFor();
  assert.equal(await state.innerText(), "Ended");
});

test("Score keeps the open part and focus without replaying the ring", async (t) => {
  const { page, example } = await openRight(t);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator("dialog").waitFor({ state: "detached" });
  assert.equal(await page.locator("#part-right").getAttribute("aria-expanded"), "true");
  assert.ok(await example.evaluate((el) => el.matches(":focus")));
  assert.equal(
    await page
      .locator(".score-grow path")
      .first()
      .evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).animationName),
    "none",
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";

test("Activity opens on Feed, filters the same entries and links to decisions and Trouble", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(4000);
  for (const data of ["some", "none", "much"] as const) {
    const server = await serveMadeUp({ data });
    t.after(() => server.stop());
    const pending = Promise.withResolvers<void>();
    if (data === "some")
      await page.route(
        "**/page/previews",
        async (route) => {
          await pending.promise;
          await route.continue();
        },
        { times: 1 },
      );
    await page.goto(server.url + "#activity");
    const totals = page.locator(".totals");
    await totals.waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Feed", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    if (data === "none") {
      assert.deepEqual(await totals.locator("b").allTextContents(), ["0", "0", "0", "0"]);
      assert.equal(await page.locator(".feed section .empty").innerText(), "Nothing here.");
      continue;
    }
    if (data === "much") {
      await page.locator(".totals button").last().tap();
      await page.locator(".trigger").first().filter({ hasText: "<script>" }).waitFor();
      assert.equal(await page.locator(".feed img,.feed script").count(), 0);
    }
    const entries = page.locator(".delivery");
    const first = entries.first();
    if (data === "some") {
      const search = entries.nth(1);
      assert.equal(await search.locator(".trigger").innerText(), "Searched memory");
      pending.resolve();
      await search
        .locator(".trigger")
        .filter({ hasText: "which pier for evening ferries" })
        .waitFor();
      assert.equal(await search.locator(".keyword").innerText(), "Keyword match 4.5");
      assert.equal(
        Number(await search.locator(".match rect").nth(1).getAttribute("width")),
        (4.5 / 5.5) * 100,
      );
    }
    assert.equal(await first.locator(".subject-line").count(), 2);
    await first.locator(".delivery-head").tap();
    await first.locator(".delivery-head[aria-expanded=true]").waitFor();
    assert.equal(await first.locator(".subject-line").count(), data === "some" ? 4 : 3);
    assert.equal(
      await first.locator(".subject-line").first().getAttribute("class"),
      "subject-line named",
    );
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 740 });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.evaluate("document.fonts.ready");
        assert.equal(await page.evaluate("document.documentElement.scrollWidth"), width);
        assert.equal(
          await page.evaluate(
            "Array.from(document.querySelectorAll('.feed *')).some(el=>el.getBoundingClientRect().right>innerWidth)",
          ),
          false,
        );
        assert.equal(
          await page.evaluate("getComputedStyle(document.body).backgroundColor"),
          colorScheme === "light" ? "rgb(255, 255, 255)" : "rgb(11, 11, 11)",
        );
      }
    }
    if (data === "much") continue;
    assert.equal(await first.locator(".subject-line").nth(1).locator("button").count(), 0);
    assert.equal(
      await first.locator(".subject-line").nth(1).locator("span").innerText(),
      "you can merge when green",
    );
    assert.match(await first.innerText(), /Left out: not about this/);
    assert.deepEqual(await totals.locator("b").allTextContents(), ["14", "4", "2", "1"]);
    assert.equal(await entries.nth(1).locator(".match rect").first().getAttribute("width"), "94");
    assert.match(await entries.nth(2).innerText(), /Told nothing · 1 left out/);
    await first.locator(".subject").first().tap();
    await page.locator("dialog[open]").waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).tap();
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    for (const [i, count] of [6, 4, 2, 1].entries()) {
      const button = totals.locator("button").nth(i);
      await button.tap();
      await totals.locator("button").nth(i).and(page.locator("[aria-pressed=true]")).waitFor();
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".feed section").first().locator(".delivery").count(), count);
    }
    await first.locator(".trigger").filter({ hasText: "which pier for evening ferries" }).waitFor();
    assert.equal(await entries.nth(1).locator(".match").count(), 0);
    assert.equal(
      await entries.nth(1).locator(".trigger").innerText(),
      "Searched memory · words unavailable",
    );
    assert.match(await first.innerText(), /which pier for evening ferries/);
    await totals.locator("button").last().tap();
    await page.getByRole("button", { name: "More entries" }).tap();
    await entries.nth(50).waitFor();
    await page.locator(".feed-alert").tap();
    await page.locator(".weekly").waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Trouble", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
  }
});

test("Activity refresh distinguishes a pending search preview from a failed lookup", async (t) => {
  const server = await serveMadeUp({ data: "some" });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(server.url + "#activity");
  const trigger = page.locator(".delivery").nth(1).locator(".trigger");
  const loaded = trigger.filter({ hasText: "which pier for evening ferries" });
  await loaded.waitFor();

  const release = Promise.withResolvers<void>();
  await page.route(
    "**/page/previews",
    async (route) => {
      await release.promise;
      await route.abort();
    },
    { times: 1 },
  );
  const request = page.waitForRequest("**/page/previews");
  await page.evaluate("dispatchEvent(new Event('online'))");
  await request;
  try {
    assert.equal(await trigger.innerText(), "Searched memory");
  } finally {
    release.resolve();
  }
  await trigger.filter({ hasText: "words unavailable" }).waitFor();
  await page.evaluate("dispatchEvent(new Event('online'))");
  await loaded.waitFor();
});

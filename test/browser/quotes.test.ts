import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";

test("the harbor map exchange fits a 390 px screen", async (t) => {
  const server = await serveMadeUp();
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(server.url + "/#decisions");
  await page.getByRole("button", { name: /The harbor map opens on the pier/ }).click();
  await page.getByRole("button", { name: "Answering" }).click();
  await page.locator(".open dd:nth-of-type(2) strong").waitFor();
  await page.evaluate("document.fonts.ready");
  const quote = page.locator(".open dd").first();
  assert.equal(await quote.locator("h1").innerText(), "First view");
  assert.equal(await quote.locator("strong").innerText(), "pier");
  assert.equal(await quote.locator("em").innerText(), "low tide");
  assert.equal(await quote.locator("p code").innerText(), "pier-east");
  assert.equal(await quote.locator("li").count(), 2);
  assert.equal(await quote.locator("a").first().innerText(), "tide chart");
  assert.equal(await quote.locator("td").last().innerText(), "North promenade");
  assert.match(await quote.locator("pre code").innerText(), /^map.open/);
  assert.equal(await page.locator(".open dd:nth-of-type(2) strong").innerText(), "map");
  assert.equal(
    await quote.evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).fontSize),
    await quote
      .locator("h1")
      .evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).fontSize),
  );
  assert.ok(
    await quote
      .locator("p")
      .first()
      .evaluate(
        (el) => parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).marginTop) > 0,
      ),
  );
  assert.ok(
    await quote
      .locator("a")
      .last()
      .evaluate((el) => el.getClientRects().length > 1),
  );
  for (const selector of ["pre", ".scroll"]) {
    assert.ok(
      await quote
        .locator(selector)
        .evaluate(
          (el) =>
            el.scrollWidth > el.clientWidth &&
            el.ownerDocument.defaultView.getComputedStyle(el).overflowX === "auto",
        ),
    );
  }
  assert.equal(await quote.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  assert.equal(await page.evaluate("document.documentElement.scrollWidth"), 390);
});

test("a hostile exchange draws only the intended link and requests no image but the logo", async (t) => {
  const server = await serveMadeUp({ data: "much" });
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const images: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "image") images.push(request.url());
  });
  await page.goto(server.url + "/#decisions");
  await page.getByRole("button", { name: /The sign says/ }).click();
  const detail = page.locator(".open");
  await detail.getByRole("button", { name: "Answering" }).click();
  assert.equal(await detail.locator("dd").nth(1).innerText(), "sign run guide");
  assert.equal(
    await detail.locator("dd").first().innerText(),
    `<img src=x onerror="document.title='broken'"><script>document.title='broken'</script>`,
  );
  assert.equal(await detail.locator("img, script, [onerror]").count(), 0);
  assert.equal(await detail.locator("a").count(), 1);
  assert.equal(await detail.locator("a").getAttribute("href"), "http://harbor.example/guide");
  assert.deepEqual(images, [`${server.url}/page/logo.png`]);
});

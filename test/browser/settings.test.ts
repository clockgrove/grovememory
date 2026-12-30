import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";

test("Settings confirms connected switches, pause and cost on a phone", async (t) => {
  const server = await serveMadeUp({});
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(4000);
  await page.goto(server.url);
  await page.locator('[data-key="tab-settings"]').click();
  const one = page.getByRole("switch", { name: "Work on harbor" });
  await one.waitFor();
  assert.equal(await page.getByRole("switch").count(), 4);
  assert.equal(await page.getByText(/Last active .* ago/).count(), 3);
  assert.equal(await page.locator("details[open]").count(), 0);
  assert.equal(await page.getByText("Last sync").isVisible(), false);
  await page.getByText("$0.60 of $5.00", { exact: true }).waitFor();
  await page.getByText("Reading today", { exact: true }).waitFor();
  await page.getByText("Judging today", { exact: true }).waitFor();
  await page.getByText("$0.12 of $0.50", { exact: true }).waitFor();
  await page.getByText("$30.00", { exact: true }).waitFor();
  await page.getByText("Details", { exact: true }).click();
  for (const name of ["Last sync", "Region", "By step, 30 days", "By model, 30 days"])
    await page.getByText(name, { exact: true }).waitFor();
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/page/session",
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await one.click();
  await one.and(page.locator('[aria-busy="true"]')).waitFor();
  assert.equal(await one.isChecked(), true);
  release.resolve();
  await page.getByText("Waiting for the computer").waitFor();
  assert.equal(await one.isChecked(), false);
  await page.route("**/page/session", (route) => route.fulfill({ status: 500 }), { times: 1 });
  await one.click();
  await page.locator(".setting-label").getByText("Not saved").waitFor();
  assert.equal(await one.isChecked(), false);
  await one.click();
  await page.getByRole("switch", { name: "Work on harbor", checked: true }).waitFor();
  const pause = page.getByRole("switch", { name: "Pause the memory" });
  await page.getByText(/sessions hear nothing until you turn the memory back on/).waitFor();
  assert.equal(await pause.isChecked(), false);
  await pause.click();
  await page.getByRole("switch", { name: "Pause the memory", checked: true }).waitFor();
  assert.equal((await (await page.request.get(server.url + "/page/settings")).json()).on, false);
  assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
});

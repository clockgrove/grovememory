import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { createPageData } from "../../src/page-data.ts";
import { serveMadeUp } from "../../src/page-local.ts";
import { madeUp } from "../../src/page-made-up.ts";

test("record capacity warns in Settings at three quarters of the estimate", async (t) => {
  const server = await serveMadeUp({ data: "none" });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const store = await madeUp("none");
  const data = createPageData(store);
  await page.route("**/page/settings", async (route) => {
    await route.fulfill({ json: await data.settings() });
  });
  const items = Array.from({ length: 30000 }, (_, n) => ({
    kind: "reading" as const,
    id: `look-${n}`,
    message: `letter-${n}`,
    decisions: [],
    by: "reader",
    saidAt: "2031-01-01T00:00:00.000Z",
    receivedAt: "2031-01-01T00:00:00.000Z",
    text: "",
  }));
  store.record.items = async () => items.slice(1);
  await page.goto(server.url + "/#settings");
  await page.getByText("29,999 of about 40,000 items").waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  store.record.items = async () => items;
  await page.reload();
  await page.getByText("30,000 of about 40,000 items").waitFor();
  assert.match(await page.getByRole("alert").innerText(), /Server memory is running low/);
});

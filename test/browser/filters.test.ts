import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import type { Decisions } from "../../src/page-data.ts";
import { serveMadeUp } from "../../src/page-local.ts";

test("phone filters fit in one row and Settings switches share the label inset", async (t) => {
  const server = await serveMadeUp();
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 664 },
  });
  page.setDefaultTimeout(4000);
  const pageWidth = () => page.evaluate("document.documentElement.scrollWidth");
  const ready = async () => {
    await page.evaluate("document.fonts.ready");
    await page.evaluate(
      "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))",
    );
  };
  const filters = page.getByRole("group", { name: "List" });
  for (const projects of [3, 12]) {
    if (projects === 12) {
      await page.route("**/page/decisions", async (route) => {
        const response = await route.fetch();
        const data: Decisions = await response.json();
        const [first] = data.rows;
        assert.ok(first);
        for (const name of [
          "anchor",
          "beacon",
          "buoy",
          "cove",
          "dock",
          "ferry",
          "jetty",
          "sail",
          "wharf",
        ])
          data.rows.push({ ...first, id: name, about: [name] });
        await route.fulfill({ response, json: data });
      });
    }
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 664 });
        await page.goto("about:blank");
        await page.goto(server.url + "/#decisions");
        await filters.waitFor();
        await ready();
        assert.equal(await pageWidth(), width);
        const buttons = filters.getByRole("button");
        assert.equal(await buttons.count(), 4);
        const layout = await buttons.evaluateAll((nodes) =>
          nodes.map((el) => {
            const { x, y, height, width } = el.getBoundingClientRect();
            return {
              x,
              y,
              height,
              width,
              fits: [el, ...el.children].every(
                (child) =>
                  child.scrollWidth <= child.clientWidth &&
                  child.scrollHeight <= child.clientHeight,
              ),
            };
          }),
        );
        const group = await filters.boundingBox();
        assert.ok(group);
        for (const [index, button] of layout.entries()) {
          assert.equal(button.y, group.y);
          assert.equal(button.x, group.x + (index * group.width) / 4);
          assert.equal(button.width, group.width / 4);
          assert.ok(button.height >= 44 && button.width >= 44 && button.fits);
        }
        const picker = page.getByRole("combobox", { name: "Filter by project" });
        const target = await picker.boundingBox();
        const text = await page.locator(".dec .t").first().boundingBox();
        assert.ok(
          target &&
            text &&
            target.x === text.x &&
            target.y >= group.y + group.height &&
            target.width >= 44 &&
            target.height >= 44,
        );
        const last = projects === 3 ? "quay" : "wharf";
        await page.goto(server.url + "/#decisions?list=project-" + last);
        const selected = filters.getByRole("button", { name: / All$/, pressed: true });
        await selected.waitFor();
        assert.equal(await picker.locator("option").count(), projects + 2);
        const before = await filters.elementHandle();
        await page.evaluate("window.dispatchEvent(new Event('online'))");
        await before.waitForElementState("hidden");
        assert.equal(await picker.inputValue(), "project-" + last);
        await page.reload();
        await selected.waitFor();
        await ready();
        assert.equal(await picker.inputValue(), "project-" + last);
        const current = await picker.boundingBox();
        assert.ok(
          current && current.x >= 0 && current.x + current.width <= width && current.height >= 44,
        );
        assert.equal(await pageWidth(), width);
      }
    }
  }
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 664 });
    await page.goto(server.url + "/#settings");
    await page.getByRole("switch").first().waitFor();
    await ready();
    assert.equal(await pageWidth(), width);
    const edges =
      (await page.evaluate(`Array.from(document.querySelectorAll('[role=switch]'), button => {
      const box=button.closest('.box').getBoundingClientRect();
      const label=button.closest('.set').querySelector('.setting-label').getBoundingClientRect();
      const right=button.getBoundingClientRect().left+parseFloat(getComputedStyle(button).paddingLeft)+parseFloat(getComputedStyle(button,'::before').width);
      return {right,inset:box.right-right,text:label.left-box.left};
    })`)) as { right: number; inset: number; text: number }[];
    assert.ok(edges.length > 1);
    for (const edge of edges) {
      assert.equal(edge.right, edges[0]?.right);
      assert.equal(edge.inset, edge.text);
    }
  }
});

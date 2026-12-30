import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import { example } from "../helpers/judge-checks.ts";

for (const colorScheme of ["light", "dark"] as const)
  test("entry 7 judge card at 390px in " + colorScheme, async (t) => {
    const closing: (() => Promise<unknown>)[] = [];
    // Hooks run in this order, and one that throws keeps the later ones from running. The folder of
    // the example goes last: a server that still writes to it makes its removal fail.
    t.after(async () => {
      for (const close of closing) await close();
    });
    const { store } = await example(t);
    const server = await serveMadeUp({ store });
    const browser = await chromium.launch();
    closing.push(
      () => browser.close(),
      () => server.stop(),
    );
    const page = await browser.newPage({
      colorScheme,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(4000);
    await page.goto(server.url);
    const card = page.locator(".check");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const first = await card.innerText();
    assert.match(first, /Did it go by what you decided\?/);
    assert.match(first, /Paint the door green\./);
    assert.match(first, /Painted panel [01]\./);
    assert.doesNotMatch(first, /against|told|memory/i);
    assert.equal(await page.locator(".agreement").count(), 0);
    assert.equal(await page.evaluate("document.documentElement.scrollWidth"), 390);
    for (const name of ["Yes", "No", "Didn't matter", "Skip", "swipe", "left"]) {
      if (name === "swipe" || name === "left") {
        const box = await card.boundingBox();
        assert.ok(box);
        await page.mouse.move(name === "left" ? 260 : 80, box.y + 42);
        await page.mouse.down();
        await page.mouse.move(name === "left" ? 80 : 260, box.y + 44, { steps: 8 });
        await page.mouse.up();
      } else await button(name).tap();
      await page.getByText("Saved", { exact: true }).waitFor();
      assert.notEqual(await card.innerText(), first);
      const paths = await store.checks.list("checks");
      const events = await Promise.all(
        paths.map(async (p) => JSON.parse((await store.checks.read(p))!)),
      );
      const active = events.filter((e) => e.choice && !events.some((u) => u.undo === e.id));
      assert.deepEqual(
        active.map((e) => e.choice),
        [
          name === "swipe"
            ? "yes"
            : name === "left"
              ? "no"
              : name === "Didn't matter"
                ? "immaterial"
                : name.toLowerCase(),
        ],
      );
      await button("Undo").tap();
      await button("Undo").waitFor({ state: "hidden" });
      assert.equal(await card.innerText(), first);
    }
    await page.goto(server.url + "/#score");
    const helps = page.locator("#part-helps");
    assert.equal(await helps.locator(".what").innerText(), "Judge not reliable yet");
    assert.doesNotMatch(await helps.innerText(), /[0-9]|not yet/);
    assert.match(
      (await page.locator(".score svg[role=img]").first().getAttribute("aria-label"))!,
      /Helps Judge not reliable yet/,
    );
  });

import type { Page } from "playwright-core";

/**
 * Waits until this expression holds in the page. The page's policy lets no text be run as code, so
 * `waitForFunction`, which runs it there again and again, fails unless it holds at once.
 */
export async function until(page: Page, expression: string) {
  const end = Date.now() + 4000;
  while (!(await page.evaluate(expression))) {
    if (Date.now() > end) throw new Error(`Never so: ${expression}`);
    await page.waitForTimeout(20);
  }
}

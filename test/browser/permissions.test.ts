import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import { madeUp } from "../../src/page-made-up.ts";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { testRedactor } from "../helpers/redactor.ts";
import { standings, isListed } from "../../src/view.ts";

test("the owner filters permissions, opens one to all, takes it back and ends it", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "permissions-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const record = new MemoryRecord(new LocalFolder(folder), testRedactor());
  const saidAt = new Date().toISOString();
  for (const [id, text] of [
    ["grant", "You may run the preview without asking."],
    ["choice", "Use green in the preview."],
  ] as const) {
    await record.add({
      id: "m-" + id,
      kind: "message",
      saidAt,
      text,
      session: "lantern",
      project: "dock",
    });
    await record.add({
      id,
      kind: "decision",
      message: "m-" + id,
      text,
      words: text,
      saidAt,
      lasts: "standing",
      applies: "everywhere",
      holdsBack: false,
      does: [],
      ...(id === "grant" && { permission: { all: false, sensitive: false } }),
    });
  }
  const server = await serveMadeUp({ store: { ...(await madeUp("none")), record } });
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4000);
  await page.goto(server.url + "/#decisions");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const row = page.locator('[data-key="list-grant"]');
  await row.waitFor();
  assert.equal(await page.locator(".dec").count(), 2);
  await button("Permissions").click();
  await button("Permissions").and(page.locator("[aria-pressed=true]")).waitFor();
  assert.equal(await page.locator(".dec").count(), 1);
  assert.match(await row.innerText(), /lantern/);
  await row.click();
  await button("Open to all sessions").click();
  await button("Limit to original session").waitFor();
  await button("Close").click();
  await row.filter({ hasText: "all sessions" }).waitFor();
  assert.match(await row.innerText(), /all sessions/);
  assert.equal(standings(await record.items()).get("grant")?.decision.permission?.all, true);
  await page.reload();
  await row.click();
  await button("Limit to original session").click();
  await button("Open to all sessions").waitFor();
  await button("Close").click();
  await row.filter({ hasText: "lantern" }).waitFor();
  await row.click();
  assert.match(await row.innerText(), /lantern/);
  await button("It's over").click();
  await button("It holds again").waitFor();
  const items = await record.items();
  assert.deepEqual(
    items
      .filter((one) => one.kind === "wording")
      .sort((a, b) => a.saidAt.localeCompare(b.saidAt))
      .map((one) => one.permissionAll),
    [true, false],
  );
  const ended = standings(items).get("grant");
  assert.ok(ended && !isListed(ended));
  assert.equal(ended.decision.permission?.all, false);
  assert.equal(ended.decision.text, "You may run the preview without asking.");
});

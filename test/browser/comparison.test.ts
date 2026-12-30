import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import { madeUp } from "../../src/page-made-up.ts";
import { score } from "../../src/score.ts";
import { events, when } from "../helpers/comparison.ts";

test("Score shows shadow volume and balance, high baseline and the reason for stopping", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const at = when(4);
  const store = await madeUp("some", new Date(at), "UTC");
  store.now = () => new Date(at);
  const latest = (await store.days("2031-01-01", "2031-02-01")).at(-1)!;
  const server = await serveMadeUp({ store });
  t.after(() => server.stop());
  const page = await browser.newPage();
  const report = async (log: ReturnType<typeof events>) => {
    latest.score = { ...score(log, [], { at, zone: "UTC", heard: at }), lines: [] };
    await page.goto(server.url + "/#score");
    await page.reload();
    return page.locator(".score").innerText({ timeout: 5000 });
  };
  const shadow = await report(events(10, 20, false));
  assert.match(shadow, /Both groups were told. 15 judged moments a week/);
  assert.match(shadow, /The groups came out alike/);
  const log = events(18, 40);
  assert.match(await report(log), /Hardly needed: sessions get this right anyway/);
  const vote = log[1]!;
  assert.ok(vote.kind === "assessment");
  vote.loss = true;
  assert.match(await report(log), /Holding back stopped. The memory caused a loss/);
});

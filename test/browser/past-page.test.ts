import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { chromium, type Page } from "playwright-core";
import { historyFile, scanHistory } from "../../src/history-store.ts";
import { openRecord } from "../../src/open.ts";
import { day, does, said } from "../helpers/items.ts";
import { testRedactor } from "../helpers/redactor.ts";
import { home } from "../helpers/setup.ts";

async function fits(page: Page) {
  assert.equal(await page.locator("html").evaluate((element) => element.scrollWidth), 390);
  assert.deepEqual(
    await page
      .locator("input,select,button,article,.passage")
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > 390)
          .map((n) => n.tagName),
      ),
    [],
  );
}

test("past-page searches, filters and reads marked private history on a phone without contacting the web app", async (t) => {
  const { logs, settings, env } = await home(t);
  const record = join(env.HOME, "other-record");
  await mkdir(settings, { recursive: true });
  await writeFile(join(settings, "record-dir"), record + "\n");
  const requests: string[] = [];
  const app = createServer(async (req, res) => {
    requests.push(req.url ?? "");
    requests.push(await text(req));
    res.end();
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => {
    app.close();
  });
  const address = app.address();
  assert.ok(address && typeof address === "object");
  const child = spawn(process.execPath, ["src/grovememory.ts", "past-page"], {
    env: {
      ...env,
      GROVEMEMORY_DIR: undefined,
      NODE_OPTIONS: "",
      GROVEMEMORY_SERVER: "http://127.0.0.1:" + address.port,
      GROVEMEMORY_SERVER_KEY: "invented",
      GROVEMEMORY_TIME_ZONE: "UTC",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (child.kill()) await once(child, "exit");
  });
  const line = await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(() => {
      throw new Error("Command quit before printing address");
    }),
  ]);
  const url = String(line[0]).trim();
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  context.setDefaultTimeout(5000);
  const outside: string[] = [];
  context.on("request", (req) => {
    if (new URL(req.url()).origin !== new URL(url).origin) outside.push(req.url());
  });
  const page = await context.newPage();
  await page.goto(url);
  assert.match(await page.innerText("main"), /history service is not running/);
  await mkdir(join(logs, "pots"));
  const grant = 'glaze <img src="https://outside.invalid/"> ' + "z".repeat(600);
  const rows = [
    grant,
    [{ type: "text", text: "glaze report" }],
    [{ type: "tool_use", id: "tool", name: "Bash", input: { command: "glaze check" } }],
    ...Array.from({ length: 15 }, (_, i) => [{ type: "text", text: "kiln note " + i }]),
  ].map((content, i) => ({
    uuid: "u" + i,
    sessionId: "kiln",
    timestamp: day(i + 1),
    origin: { kind: "human" },
    type: typeof content === "string" ? "user" : "assistant",
    message: { content },
  }));
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    rows.map((row) => JSON.stringify(row) + "\n").join(""),
  );
  await scanHistory({ roots: [logs], settings, record, projects: { kiln: "pots" }, readers: 1 });
  const memory = openRecord({ ...env, GROVEMEMORY_DIR: record }, testRedactor());
  const [source, decision] = said(
    "blue",
    1,
    { text: "Use blue.", permission: { all: false, sensitive: false } },
    { id: "claude-u0", session: "kiln", text: grant },
  );
  assert.ok(source && decision?.kind === "decision");
  for (const { receivedAt: _, ...item } of [source, { ...decision, message: source.id }])
    await memory.add(item);
  await memory.finishChanges();
  {
    using db = new DatabaseSync(historyFile(record));
    db.prepare("UPDATE meta SET value=json_set(value,'$.left',2) WHERE name='progress'").run();
  }
  const search = async () => {
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.waitForLoadState();
  };
  await page.getByRole("searchbox").fill("glaze");
  await search();
  assert.match(await page.innerText("main"), /still being filled. 2 logs left/);
  assert.match(await page.innerText("main"), /history service is not running/);
  assert.deepEqual(await page.locator("h2").allTextContents(), [
    "Person typed (newest last)",
    "Agents said",
    "Agents ran",
  ]);
  const hits = page.locator(".hit");
  assert.equal(await hits.count(), 3);
  assert.ok((await hits.nth(0).innerText()).includes(grant));
  assert.doesNotMatch(await hits.first().innerText(), /No longer holds/);
  for (const { receivedAt: _, ...item } of said("green", 2, {
    text: "Use green.",
    ...does("replaces", "blue", "yes"),
  }))
    await memory.add(item);
  await memory.finishChanges();
  await search();
  assert.match(
    await hits.nth(0).innerText(),
    /No longer holds: "Use blue." Replaced .* by "Use green."/,
  );
  assert.match(await hits.nth(1).innerText(), /glaze report/);
  assert.match(await hits.nth(2).innerText(), /glaze check/);
  await fits(page);
  const opened = context.waitForEvent("page");
  await hits.first().click();
  const session = await opened;
  assert.ok((await session.innerText("#selected")).includes(grant));
  assert.match(await session.innerText("main"), /kiln note 9/);
  await fits(session);
  await session.getByText("Later entries").click();
  assert.match(await session.innerText("#selected"), /kiln note 10/);
  assert.match(await session.innerText("main"), /kiln note 14/);
  await page.getByLabel("Project").fill("orchard");
  await search();
  assert.match(await page.innerText("main"), /No matching entries/);
  await page.getByLabel("Project").fill("pots");
  await page.getByLabel("Harness").selectOption("codex");
  await search();
  assert.equal(await hits.count(), 0);
  await page.getByLabel("Harness").selectOption("claude-code");
  await page.getByLabel("From").fill("2031-04-02T09:00");
  await page.getByLabel("Before").fill("2031-04-03T09:00");
  await search();
  assert.equal(await hits.count(), 1);
  assert.match(await hits.innerText(), /glaze report/);
  await fits(page);
  assert.deepEqual(outside, []);
  assert.deepEqual(requests, []);
});

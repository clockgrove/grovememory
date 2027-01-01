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
import { servePast } from "../../src/past-page.ts";
import { clock, past } from "../../src/past.ts";
import { openRecord } from "../../src/open.ts";
import { day, does, said } from "../helpers/items.ts";
import { testRedactor } from "../helpers/redactor.ts";
import { home } from "../helpers/setup.ts";

async function fits(page: Page) {
  assert.equal(await page.locator("script").count(), 0);
  assert.equal(await page.locator("html").evaluate((element) => element.scrollWidth), 390);
  assert.deepEqual(
    await page
      .locator("input,select,button,article,.passage,.answer,.follow,small")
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
    "Person typed (newest first)",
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

test("the page puts newest replies first and dims only their context in both views", async (t) => {
  const { logs, settings, env } = await home(t);
  const record = env.GROVEMEMORY_DIR;
  await mkdir(join(logs, "pots"));
  await mkdir(settings, { recursive: true });
  const title = "Glaze samples";
  const older = "Label the glaze samples by firing date.";
  const latest = "Keep the blue glaze for the breakfast bowls.";
  const question =
    "We checked the clay before firing. Each bowl had a small stamp on the base so we could tell which finish we used after the kiln cooled. " +
    "We fired two sets of bowls on the same shelf. The clay and firing schedule were identical. After cooling, we checked the rims for cracks and compared the colors in daylight.\n" +
    "The cobalt batch came out glossy.\nThe second batch has a satin finish.\nBoth survived the hot wash.\nWhich should we keep?";
  const rows = [older, question, latest].map((text, i) => ({
    uuid: "u" + i,
    sessionId: "kiln",
    timestamp: day(i + 1),
    origin: { kind: "human" },
    type: i === 1 ? "assistant" : "user",
    message: { content: i === 1 ? [{ type: "text", text }] : text },
  }));
  await writeFile(
    join(logs, "pots/kiln.jsonl"),
    [{ type: "custom-title", sessionId: "kiln", customTitle: title }, ...rows]
      .map((row) => JSON.stringify(row) + "\n")
      .join(""),
  );
  // Assign kiln entries #1–3 before directory order can put tiles first.
  const scan = { roots: [logs], settings, record, projects: { kiln: "pots" }, readers: 1 };
  assert.equal(await scanHistory(scan), 1);
  const short = "Should we keep the satin finish or the cobalt?";
  const bowls =
    "For the breakfast bowls we fired yesterday, should we keep the satin finish or go with the cobalt?";
  const followUp = "So, " + short.toLowerCase() + "\nWhy?";
  const threeLines = "Pick?\nSatin or cobalt?\nWhy?";
  const ending = "Which finish should we keep?\nSatin or cobalt?\nWhy?";
  await writeFile(
    join(logs, "pots/tiles.jsonl"),
    [
      short,
      "Keep the second.",
      followUp,
      "It matches the bowls.",
      threeLines,
      "Choose satin.",
      question.split("\n")[0] + "\n" + ending,
      "Choose glossy.",
      "We compared the two batches again after washing them.\nSatin or\ncobalt?\nBoth finishes survived.\nWhich one?",
      "Use the blue.",
      bowls,
      "Keep both.",
    ]
      .map(
        (text, i) =>
          JSON.stringify({
            ...rows[(i % 2) + 1],
            uuid: "tile" + i,
            sessionId: "tiles",
            timestamp: day(i + 4),
            message: { content: i % 2 ? text : [{ type: "text", text }] },
          }) + "\n",
      )
      .join(""),
  );
  assert.equal(await scanHistory(scan), 1);
  const local = clock("UTC");
  const options = { ...env, GROVEMEMORY_TIME_ZONE: "UTC" };
  const { server, url } = await servePast(options);
  t.after(() => {
    server.close();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 840 } });
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole("searchbox").fill(title);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const labels = ["Newest typed in matching sessions", "Person typed"];
  const quoted = (text: string) => text.replace(/^/gm, "> ");
  const tool = (await past("past_find", { query: title }, options)).content[0]!.text;
  for (const [i, label] of labels.entries()) {
    const section = page.locator("section").nth(i);
    assert.equal(await section.locator("h2").textContent(), label + " (newest first)");
    assert.deepEqual(await section.locator(".passage").allTextContents(), [latest, older]);
  }
  assert.ok(
    tool.includes(
      [
        "Newest typed in matching sessions",
        `#3 ${local(day(3))} claude-code "${title}" · person · typed`,
        quoted(latest),
        `#1 ${local(day(1))} claude-code "${title}" · person · typed`,
        quoted(older),
        `Last reply #2 ${local(day(2))} claude-code "${title}" · agent · said`,
        quoted(question),
      ].join("\n"),
    ),
    tool,
  );
  assert.equal(tool.split(quoted(latest)).length, 2);
  const opened = context.waitForEvent("page");
  await page.locator(".hit").first().click();
  const session = await opened;
  async function visible(view: Page, selector: string, words: string) {
    for (const width of [1200, 390]) {
      await view.setViewportSize({ width, height: 840 });
      const shown = await view
        .locator(selector)
        .first()
        .evaluate((answer, words) => {
          const text = answer.firstChild;
          const start = text.textContent.indexOf(words);
          if (start < 0) return false;
          const range = answer.ownerDocument.createRange();
          range.setStart(text, start);
          range.setEnd(text, start + words.length);
          const bounds = answer.getBoundingClientRect();
          const rect = range.getBoundingClientRect();
          return rect.height > 0 && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
        }, words);
      assert.ok(shown, `${words} should be visible at ${width}px`);
    }
  }
  for (const view of [page, session]) {
    const hit = view.locator(view === page ? ".hit" : "#selected").first();
    assert.equal(
      await hit.locator("small").textContent(),
      `${local(day(3))} · ${title} · claude-code · You · pots · #3`,
    );
    assert.equal(
      await hit.locator(".answer").textContent(),
      `Answering ${local(day(2))}: ${view === page ? question.replaceAll("\n", " ") : question}`,
    );
    assert.equal(await hit.locator(".answer + .passage").textContent(), latest);
    await visible(
      view,
      view === page ? ".hit .answer" : "#selected .answer",
      view === page ? "We checked the clay before firing." : "Which should we keep?",
    );
    await fits(view);
    for (const colorScheme of ["light", "dark"] as const) {
      await view.emulateMedia({ colorScheme });
      const colors = await hit.evaluate((el) => {
        const style = el.ownerDocument.defaultView.getComputedStyle;
        const answer = el.querySelector(".answer");
        const message = el.querySelector(".passage");
        return [
          style(answer).color,
          style(message).color,
          style(el.querySelector("small")).color,
          style(el).color,
          Math.round(answer.clientHeight / parseFloat(style(answer).lineHeight)),
          answer.getBoundingClientRect().bottom <= message.getBoundingClientRect().top,
        ];
      });
      assert.deepEqual(colors, [colors[2], colors[3], colors[2], colors[3], 3, true]);
      assert.notEqual(colors[0], colors[1]);
    }
  }
  await page.getByRole("searchbox").fill("cobalt");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await visible(page, '.hit:has-text("Keep both.") .answer', bowls);
  assert.equal(
    await page.locator('.hit[value="3"] .answer').textContent(),
    `Answering ${local(day(2))}: […]${question.slice(question.indexOf("rims")).replaceAll("\n", " ")}`,
  );
  await visible(
    page,
    '.hit[value="3"] .answer',
    "rims for cracks and compared the colors in daylight. The cobalt",
  );
  await visible(page, '.hit:has-text("Keep the second.") .answer', short);
  await visible(
    page,
    '.hit:has-text("It matches the bowls.") .answer',
    followUp.replaceAll("\n", " "),
  );
  await visible(page, '.hit:has-text("Choose satin.") .answer', threeLines.replaceAll("\n", " "));
  await visible(page, '.hit:has-text("Choose glossy.") .answer', ending.replaceAll("\n", " "));
  await visible(page, '.hit:has-text("Use the blue.") .answer', "Satin or cobalt?");
  await visible(page, '.hit[value="3"] .answer', "The cobalt batch came out glossy.");
});

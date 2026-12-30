import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { chromium, type Page } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import type { DecisionDetail } from "../../src/page-data.ts";

async function phone(t: TestContext, data: "some" | "much" = "some", view = "decisions") {
  const server = await serveMadeUp({ data });
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  page.setDefaultTimeout(4000);
  await page.goto(server.url + "/#" + view);
  await page
    .locator(view === "today" ? ".card" : ".dec")
    .first()
    .waitFor();
  return page;
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, id = "d4") => page.locator(`[data-key="list-${id}"]`);
async function detail(page: Page, id = "d4"): Promise<DecisionDetail> {
  return (await page.request.get(new URL("/page/decision?id=" + id, page.url()).href)).json();
}

const part = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "List" })
    .getByRole("button", { name: new RegExp(" " + name + "$") });
async function selectPart(page: Page, name: string) {
  const target = part(page, name);
  await target.click();
  await target.and(page.locator("[aria-pressed=true]")).waitFor();
}
const picker = (page: Page) => page.getByRole("combobox", { name: "Filter by project" });
const ids = (page: Page) =>
  page.locator(".dec").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")));

test("project counts follow standing and search, keeping an empty choice", async (t) => {
  const page = await phone(t);
  const options = () => picker(page).locator("option").allTextContents();
  assert.deepEqual(await options(), [
    "Any project (9)",
    "Everywhere (2)",
    "harbor (4)",
    "quay (2)",
    "lantern (1)",
  ]);
  await picker(page).selectOption("project-harbor");
  await selectPart(page, "Once or idea");
  assert.deepEqual(await options(), [
    "Any project (3)",
    "Everywhere (0)",
    "quay (2)",
    "lantern (1)",
    "harbor (0)",
  ]);
  await page.getByRole("searchbox").fill("round");
  assert.deepEqual(await options(), [
    "Any project (1)",
    "Everywhere (0)",
    "lantern (1)",
    "harbor (0)",
  ]);
  assert.equal(await picker(page).inputValue(), "project-harbor");
  await selectPart(page, "Over");
  await page.getByRole("searchbox").fill("");
  await picker(page).selectOption("everywhere");
  assert.deepEqual(await ids(page), ["list-d11"]);
});

test("combined filters narrow Over within one project", async (t) => {
  const page = await phone(t);
  await row(page, "d3").click();
  await button(page, "It's over").click();
  await button(page, "It holds again").waitFor();
  await button(page, "Close").click();
  await selectPart(page, "Over");
  await picker(page).selectOption("project-lantern");
  assert.deepEqual(await ids(page), ["list-d3", "list-d2"]);
  await page.getByRole("searchbox").fill("strings");
  assert.deepEqual(await ids(page), ["list-d2"]);
});

test("live counts include only search matches in the project", async (t) => {
  const page = await phone(t);
  const counts = () => page.locator(".seg strong").allTextContents();
  await picker(page).selectOption("project-lantern");
  assert.deepEqual(await counts(), ["1", "1", "1", "3"]);
  await page.getByRole("searchbox").pressSequentially("prices");
  assert.deepEqual(await counts(), ["1", "0", "1", "2"]);
  await page.getByRole("searchbox").fill("cents");
  assert.deepEqual(await counts(), ["1", "0", "0", "1"]);
});

test("blank searches offer no matches elsewhere", async (t) => {
  const page = await phone(t);
  await picker(page).selectOption("everywhere");
  await selectPart(page, "Once or idea");
  const search = page.getByRole("searchbox");
  for (const query of ["", "   "]) {
    await search.fill(query);
    assert.equal(await page.locator(".empty").innerText(), "None");
    assert.equal(await page.locator(".box button").count(), 0);
  }
});

test("elsewhere keeps the query and clears both restrictions", async (t) => {
  const page = await phone(t);
  await picker(page).selectOption("project-harbor");
  await selectPart(page, "Over");
  const search = page.getByRole("searchbox");
  await search.fill("zebra crossing");
  assert.equal(await page.locator(".empty").innerText(), "No matches");
  await search.fill("lantern");
  assert.match(await page.locator(".empty").innerText(), /Matches elsewhere/);
  assert.equal(await page.locator(".box button").count(), 1);
  await button(page, "Show 3 elsewhere").click();
  await row(page, "d7").waitFor();
  assert.equal(await search.inputValue(), "lantern");
  assert.equal(await picker(page).inputValue(), "any");
  assert.equal(await part(page, "All").getAttribute("aria-pressed"), "true");
  assert.deepEqual(await ids(page), ["list-d7", "list-d3", "list-d2"]);
});

test("accessible standings announce count, name and pressed choice", async (t) => {
  const page = await phone(t);
  const group = page.getByRole("group", { name: "List" });
  const names = ["9 In force", "3 Once or idea", "2 Over", "14 All"];
  for (const name of names) {
    const target = group.getByRole("button", { name, exact: true });
    await target.click();
    await group.getByRole("button", { name, exact: true, pressed: true }).waitFor();
    assert.equal(await group.getByRole("button", { pressed: true }).count(), 1);
    assert.equal(await group.getByRole("button", { name, exact: true, pressed: true }).count(), 1);
  }
});

test("find and inspect", async (t) => {
  const page = await phone(t);
  const search = page.getByRole("searchbox");
  assert.equal(await search.count(), 1);
  await selectPart(page, "All");
  for (const query of ["Harbor is not", "I've looked", "d4"]) {
    await search.fill(query);
    assert.equal(await page.locator(".dec").count(), 1);
    assert.match(await row(page).innerText(), /Harbor is not published/);
  }
  await search.fill("lantern");
  assert.equal(await row(page, "d2").count(), 1);
  await search.fill("");
  await picker(page).selectOption("project-harbor");
  await search.fill("lantern");
  await page.getByText("Matches elsewhere").waitFor();
  await search.fill("");
  assert.equal(await row(page, "d3").count(), 0);
  assert.match(await row(page).innerText(), /harbor\s+Hold\s+\w+ \d+/);
  assert.equal(await row(page).locator(".state.hold path").count(), 1);
  await row(page).tap();
  const sheet = page.getByRole("dialog");
  await button(page, "Answering").waitFor();
  assert.match(await sheet.innerText(), /Work on harbor/);
  assert.match(await sheet.innerText(), /Until the prices are checked/);
  assert.match(await sheet.innerText(), /I've looked/);
  assert.equal(await sheet.locator("strong").isVisible(), false);
  const columns = await sheet
    .locator("dt")
    .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().left));
  assert.equal(new Set(columns).size, 1);
  await button(page, "Answering").click();
  assert.equal(await sheet.locator("strong").innerText(), "publish");
  assert.equal(await sheet.locator(".open > :last-child").textContent(), "d4");
  await button(page, "Close").click();
  await picker(page).selectOption("any");
  await row(page, "d3").click();
  await sheet.locator(".past").waitFor();
  assert.match(await sheet.locator(".past").innerText(), /prices as text/);
  assert.doesNotMatch(await sheet.innerText(), /Until changed/);
});

test("decision actions", async (t) => {
  const page = await phone(t);
  await row(page).tap();
  const choices = page.locator(".choices button");
  assert.deepEqual(await choices.allTextContents(), [
    "Edit",
    "It's over",
    "Just once",
    "Never said it",
  ]);
  await button(page, "It's over").click();
  await button(page, "It holds again").waitFor();
  assert.deepEqual(await choices.allTextContents(), ["It holds again"]);
  assert.equal((await detail(page)).correction?.says, "outdated");
  await button(page, "It holds again").click();
  await button(page, "Just once").waitFor();
  assert.equal((await detail(page)).correction?.says, "still true");
});

async function drag(page: Page, dx: number, dy = 0, x = 190, label?: string, id = "d4") {
  await row(page, id).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = await row(page, id).boundingBox();
  assert.ok(box);
  const y = box.y + box.height / 2;
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  const moving = page.locator(".swipe-row.dragging");
  let before = "";
  for (let i = 1; i <= 4; i++) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + (dx * i) / 4, y: y + (dy * i) / 4 }],
    });
    if (label && i === 2) {
      await moving.waitFor();
      assert.equal(await moving.locator(".answer-label").innerText(), label);
      before = await moving.evaluate(
        (el) => el.ownerDocument.defaultView.getComputedStyle(el).backgroundColor,
      );
    }
  }
  if (label) {
    await page.locator(".swipe-row.ready").waitFor();
    assert.notEqual(
      await moving.evaluate(
        (el) => el.ownerDocument.defaultView.getComputedStyle(el).backgroundColor,
      ),
      before,
    );
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
  assert.equal(await page.locator("dialog[open]").count(), 0);
}

test("swipe and undo", async (t) => {
  const page = await phone(t);
  const undo = page.locator(".saved-row").getByRole("button", { name: "Undo" });
  const visible = async () => {
    await undo.waitFor();
    const box = await undo.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 844);
    assert.ok(
      await undo.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(el.ownerDocument.elementFromPoint(x + width / 2, y + height / 2));
      }),
    );
  };
  await drag(page, -120, 0, 190, "It's over");
  await row(page).waitFor({ state: "detached" });
  await visible();
  assert.equal((await detail(page)).correction?.says, "outdated");
  await selectPart(page, "Over");
  await drag(page, 120, 0, 190, "It holds again");
  await row(page).waitFor({ state: "detached" });
  assert.equal((await detail(page)).correction?.says, "still true");
  await visible();
  await undo.click();
  await row(page).waitFor();
  assert.equal((await detail(page)).correction?.says, "outdated");
  await selectPart(page, "All");
  await drag(page, 120, 0, 190, "It holds again");
  await row(page).and(page.locator(":not(.over)")).waitFor();
  await visible();
  await drag(page, -120, 0, 190, "It's over");
  await row(page).and(page.locator(".over")).waitFor();
  await visible();
  assert.equal((await detail(page)).correction?.says, "outdated");
});

test("gesture boundaries", async (t) => {
  const page = await phone(t);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") writes.push(request.url());
  });
  for (const [dx, dy] of [
    [-35, 0],
    [115, 0],
    [-100, -180],
  ] as const)
    await drag(page, dx, dy);
  await drag(page, -105, 0, 18);
  assert.deepEqual(writes, []);
  await row(page).click();
  await button(page, "It's over").click();
  await button(page, "It holds again").waitFor();
  await button(page, "Close").click();
  await selectPart(page, "Over");
  await drag(page, 120, 0, 18);
  await drag(page, -120);
  assert.equal(writes.length, 1);
  for (const name of ["Activity", "Settings"]) {
    await page.getByRole("link", { name }).click();
    await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor();
    assert.equal(await page.locator(".swipe-row,.card").count(), 0);
  }
});

test("save words", async (t) => {
  const page = await phone(t);
  await row(page).click();
  await button(page, "Edit").click();
  const field = page.getByRole("textbox", { name: "Decision", exact: true });
  const text = "Wait for the new tide chart.";
  await field.fill(text);
  await page.context().setOffline(true);
  await button(page, "Save").click();
  await page.getByText("Not saved. Try again.").waitFor();
  assert.equal(await field.inputValue(), text);
  await page.context().setOffline(false);
  await button(page, "Save").click();
  await row(page).getByText(text).waitFor();
  assert.equal((await detail(page)).sentence, text);
  await button(page, "Add").click();
  await field.fill("Draft");
  await button(page, "Cancel").click();
  await button(page, "Add").click();
  assert.equal(await field.inputValue(), "");
  await field.fill("Paint the hull amber.");
  await page.getByLabel("Where it holds").selectOption("project");
  const project = page.getByLabel("Project", { exact: true });
  await project.fill("two words");
  await button(page, "Save").click();
  await page.getByText("Check the decision and project name.").waitFor();
  assert.equal(await field.inputValue(), "Paint the hull amber.");
  assert.equal(await project.inputValue(), "two words");
  await project.fill("shipyard");
  await button(page, "Save").click();
  await page.locator(".dec .t").filter({ hasText: "Paint the hull amber." }).waitFor();
  await picker(page).selectOption("project-shipyard");
  assert.equal(await picker(page).inputValue(), "project-shipyard");
  assert.equal(await page.locator(".dec .t").innerText(), "Paint the hull amber.");
  await selectPart(page, "Over");
  await page.getByRole("searchbox").fill("amber");
  await button(page, "Add").click();
  await field.fill("Use metres.");
  await button(page, "Save").click();
  await page.locator(".dec").filter({ hasText: "Use metres." }).waitFor();
  assert.match(await page.locator(".dec").first().innerText(), /Everywhere/);
  assert.equal(await picker(page).inputValue(), "any");
  assert.equal(await part(page, "In force").getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByRole("searchbox").inputValue(), "");
  await picker(page).selectOption("project-shipyard");
  await selectPart(page, "All");
  await button(page, "Add").click();
  await field.fill("Use a blue sail.");
  await page.getByLabel("Where it holds").selectOption("project");
  await project.fill("shipyard");
  await button(page, "Save").click();
  await page.getByText("Use a blue sail.").waitFor();
  await part(page, "In force").and(page.locator("[aria-pressed=true]")).waitFor();
  assert.equal(await picker(page).inputValue(), "project-shipyard");
});

test("fix today", async (t) => {
  const page = await phone(t, "some", "today");
  await button(page, "Edit").click();
  await page.locator("textarea").fill("Check every sail.");
  await button(page, "Save").click();
  await page.locator("#decision").getByText("Check every sail.").waitFor();
  assert.equal((await detail(page)).sentence, "Check every sail.");
});

test("return to the list", async (t) => {
  const page = await phone(t, "much");
  await selectPart(page, "All");
  await picker(page).selectOption("project-harbor");
  assert.equal(new URL(page.url()).hash, "#decisions?list=all&project=project-harbor");
  await page.reload();
  await picker(page).waitFor();
  await page.getByRole("searchbox").fill("Number");
  const target = page.locator(".dec").nth(25);
  // Right after typing, Chrome can drop a script's scroll without a word. The next one holds.
  let position = 0;
  for (const end = Date.now() + 4000; !position && Date.now() < end; ) {
    position = await target.evaluate((el) => {
      el.scrollIntoView({ block: "center" });
      return el.ownerDocument.defaultView.scrollY;
    });
  }
  assert.ok(position > 0);
  for (const back of [true, false]) {
    await target.tap();
    await page.getByRole("dialog").waitFor();
    if (back) await page.goBack();
    else await button(page, "Close").click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    assert.equal(await page.evaluate("scrollY"), position);
    assert.equal(await page.getByRole("searchbox").inputValue(), "Number");
    assert.equal(await picker(page).inputValue(), "project-harbor");
    assert.equal(await part(page, "All").getAttribute("aria-pressed"), "true");
  }
});

test("a failed swipe stays visible after a second swipe", async (t) => {
  const page = await phone(t, "much");
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/page/tap",
    async (route) => {
      await release.promise;
      await route.fulfill({ status: 500 });
    },
    { times: 1 },
  );
  const started = page.waitForRequest("**/page/tap");
  await drag(page, -120, 0, 190, "It's over", "d9");
  await started;
  await drag(page, -120, 0, 190, "It's over", "d10");
  await page.locator(".saved-row button").waitFor();
  release.resolve();
  await row(page, "d9").getByText("Not saved").waitFor();
  assert.equal((await detail(page, "d10")).correction?.says, "outdated");
});

test("a failed save after Back restores the draft and project", async (t) => {
  const page = await phone(t);
  const release = Promise.withResolvers<void>();
  await page.route(
    "**/page/add",
    async (route) => {
      await release.promise;
      await route.fulfill({ status: 500 });
    },
    { times: 1 },
  );
  await button(page, "Add").click();
  const field = page.locator("textarea");
  await field.fill("Mark the inlet.");
  await page.getByLabel("Where it holds").selectOption("project");
  const project = page.getByLabel("Project", { exact: true });
  await project.fill("shipyard");
  const started = page.waitForRequest("**/page/add");
  await button(page, "Save").click();
  await started;
  await page.goBack();
  await field.waitFor({ state: "detached" });
  release.resolve();
  await page.getByText("Not saved. Try again.").waitFor();
  assert.equal(await field.inputValue(), "Mark the inlet.");
  assert.equal(await project.inputValue(), "shipyard");
  await button(page, "Save").click();
  await page.locator(".dec").filter({ hasText: "Mark the inlet." }).waitFor();
});

test("a changed addition retracts the write whose reply was lost", async (t) => {
  const page = await phone(t);
  await page.route(
    "**/page/add",
    async (route) => {
      assert.ok((await route.fetch()).ok());
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, "Add").click();
  const field = page.locator("textarea");
  await field.fill("Keep the red buoy.");
  await button(page, "Save").click();
  await page.getByText("Not saved. Try again.").waitFor();
  await field.fill("Keep the red buoy lit.");
  await button(page, "Save").click();
  await page.locator(".dec").getByText("Keep the red buoy lit.").waitFor();
  assert.deepEqual(
    await page.locator(".dec .t").filter({ hasText: "red buoy" }).allTextContents(),
    ["Keep the red buoy lit."],
  );
});

test("Edit shows the server's reason for refusing a save", async (t) => {
  const page = await phone(t);
  const error =
    "Not saved: it has a credential, an address or a number that is private. Take it out and try again.";
  await page.route("**/page/reword", (route) => route.fulfill({ status: 400, json: { error } }));
  await row(page).click();
  await button(page, "Edit").click();
  await page.locator("textarea").fill("Keep the chart.");
  await button(page, "Save").click();
  await page.getByText(error, { exact: true }).waitFor();
  assert.equal(await page.locator("textarea").inputValue(), "Keep the chart.");
});

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { chromium, type Page } from "playwright-core";
import { serveMadeUp } from "../../src/page-local.ts";
import { until } from "./until.ts";
import type { DecisionDetail } from "../../src/page-data.ts";

async function phone(t: TestContext, options: Parameters<typeof serveMadeUp>[0] = {}) {
  const server = await serveMadeUp(options);
  t.after(async () => {
    await server.stop();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(4000);
  await page.goto(server.url);
  await page.locator(".card").waitFor();
  return page;
}

async function drag(page: Page, dx: number, dy = 0, x = 180, label?: string) {
  const session = await page.context().newCDPSession(page);
  const box = await page.locator(".card").boundingBox();
  assert.ok(box);
  const y = box.y + 80;
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 5; step++) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + (dx * step) / 5, y: y + (dy * step) / 5 }],
    });
  }
  if (label) {
    await page.locator(".dragging").waitFor();
    assert.equal(await page.locator(".stamp").innerText(), label);
    const still = await page.evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches');
    assert.equal(
      await page
        .locator(".card")
        .evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).transform === "none"),
      still,
    );
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
}

async function correction(page: Page, id = "d4") {
  const response = await page.request.get(new URL("/page/decision?id=" + id, page.url()).href);
  assert.ok(response.ok());
  return ((await response.json()) as DecisionDetail).correction?.says;
}

test("Today shows the exchange, swipes both ways and replaces one reason before Undo", async (t) => {
  const page = await phone(t);
  const text = (selector: string) => page.locator(selector).innerText();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const saved = () => page.getByText("Saved", { exact: true }).waitFor();
  assert.deepEqual(
    await page
      .locator("nav a")
      .allInnerTexts()
      .then((names) => names.map((n) => n.replace(/^3\s*/, ""))),
    ["Today", "Decisions", "Score", "Activity", "Settings"],
  );
  assert.equal(await text("nav b"), "3");
  assert.equal(await page.locator(".card").count(), 1);
  assert.match(await text(".outage"), /could not identify decisions/);
  assert.doesNotMatch(await text("main"), /could not reach the server/);
  assert.equal(await text("#why"), "Sessions are waiting on this");
  assert.match(await text("#decision"), /^Harbor is not published/);
  assert.match(await text(".card"), /harbor · \w+ \d+/);
  assert.match(await text(".owner"), /hold off publishing/);
  assert.equal(await text(".excerpt strong"), "publish");
  await page.locator(".answering").tap();
  assert.match(await text("dialog[open]"), /holding back/);
  assert.equal(await text("dialog[open] em"), "price list");
  await page.keyboard.press("Escape");
  const taps: { says: string; sampled: boolean }[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/page/tap")) taps.push(request.postDataJSON());
  });
  await drag(page, 32, 0, 180, "Still true");
  await drag(page, 120, 0, 20);
  await drag(page, 12, -90);
  await page.evaluate("scrollTo(0,0)");
  assert.equal(taps.length, 0);
  await drag(page, -120, 0, 180, "Not any more");
  await saved();
  assert.equal(await correction(page), "outdated");
  assert.equal(await button("It’s over").getAttribute("aria-pressed"), "true");
  assert.equal(await text("#why"), "Readers were unsure");
  assert.equal(await page.locator(".card:focus").count(), 1);
  for (const [name, says] of [
    ["Just once", "only once"],
    ["Never said it", "wrong"],
    ["It’s over", "outdated"],
  ] as const) {
    await button(name).press("Enter");
    await page.getByRole("button", { name, pressed: true }).waitFor();
    await saved();
    assert.equal(await correction(page), says);
  }
  await button("Undo").click();
  await page.locator("#decision").filter({ hasText: "Harbor is not published" }).waitFor();
  assert.equal(await correction(page), undefined);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await drag(page, 120, 0, 180, "Still true");
  await saved();
  assert.equal(await correction(page), "still true");
  await page.keyboard.press("ArrowLeft");
  await page.getByText("Spot check").waitFor();
  await saved();
  assert.equal(await correction(page, "d1"), "outdated");
  await page.keyboard.press("ArrowRight");
  await page.getByText("All caught up.").waitFor();
  assert.equal(await correction(page, "prices-1"), "still true");
  assert.equal(taps.at(-1)?.sampled, true);
  assert.equal(await page.locator("nav b").count(), 0);
  assert.equal(await page.locator(".caught path").count(), 7);
  assert.ok(
    await page.evaluate(`[...document.querySelectorAll(".caught path")].every(path=>{
    const box=path.getBBox();
    return box.width!==box.height && (!path.previousElementSibling || box.width>path.previousElementSibling.getBBox().width);
  })`),
  );
  assert.match(await text(".caught"), /40 messages and gave 7 reminders/);
});

test("a pending answer advances without reporting success and a failed save returns the card", async (t) => {
  const page = await phone(t, { fail: true });
  const gate = Promise.withResolvers<void>();
  await page.route("**/page/tap", async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.getByRole("button", { name: "Not any more" }).click();
  try {
    await page.getByText("Saving…", { exact: true }).waitFor();
    assert.match(await page.locator("#decision").innerText(), /Release notes/);
    assert.equal(await page.getByText("Saved", { exact: true }).count(), 0);
  } finally {
    gate.resolve();
  }
  await page.getByRole("alert").waitFor();
  assert.match(await page.locator("#decision").innerText(), /^Harbor is not published/);
  assert.equal(await correction(page), undefined);
});

test("the five views fit both phones in light and dark and Activity shows recovery", async (t) => {
  const page = await phone(t);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 360, height: 560 },
  ]) {
    await page.setViewportSize(viewport);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const name of ["Today", "Decisions", "Score", "Activity", "Settings"]) {
        await page.locator("nav a").filter({ hasText: name }).click();
        await page.getByRole("heading", { name, level: 1, exact: true }).waitFor();
        await page.evaluate("document.fonts.ready");
        assert.equal(
          await page.evaluate("document.documentElement.scrollWidth"),
          viewport.width,
          name,
        );
        assert.equal(
          await page.evaluate("getComputedStyle(document.body).backgroundColor"),
          colorScheme === "dark" ? "rgb(11, 11, 11)" : "rgb(255, 255, 255)",
        );
        assert.equal(
          await page.evaluate("document.querySelector('nav').getBoundingClientRect().bottom"),
          viewport.height,
        );
        assert.equal(
          await page.evaluate("getComputedStyle(document.querySelector('h1')).fontSize"),
          "26px",
        );
        assert.equal(
          await page.evaluate("document.fonts.check('17px \"Familjen Grotesk\"')"),
          true,
        );
        if (name === "Today")
          assert.equal(
            await page.evaluate("getComputedStyle(document.querySelector('#decision')).fontSize"),
            "29px",
          );
        if (name === "Activity") {
          await page.getByRole("button", { name: "Trouble", exact: true }).click();
          await page.locator(".weekly").waitFor();
          assert.deepEqual(await page.locator("main section h2").allTextContents(), [
            "Trouble",
            "What to look at",
            "What helped",
            "Recovered",
          ]);
          assert.doesNotMatch(await page.locator("main").innerText(), /Reminders used/);
          assert.match(await page.locator("main").innerText(), /Recovered /);
        }
      }
    }
  }
});

test("a long decision wraps to its last word at 360 px", async (t) => {
  const page = await phone(t, { data: "much" });
  await page.setViewportSize({ width: 360, height: 560 });
  const title = page.locator("#decision");
  if (!(await title.innerText()).startsWith("The tide table")) {
    await page.getByRole("button", { name: "Still true" }).click();
    await page.getByText("Saved", { exact: true }).waitFor();
  }
  assert.match(await title.innerText(), /^The tide table .*nothing else\.$/s);
  assert.equal(
    await title.evaluate((el) => {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      const lines = range.getClientRects();
      const last = lines[lines.length - 1];
      return (
        lines.length > 10 &&
        last &&
        last.bottom <= el.nextElementSibling.getBoundingClientRect().top &&
        el.ownerDocument.defaultView.getComputedStyle(el).overflow === "visible"
      );
    }),
    true,
  );
  assert.equal(await page.evaluate("document.documentElement.scrollWidth"), 360);
});

test("a swipe and an arrow save while the first answer is pending", async (t) => {
  const page = await phone(t);
  const gate = Promise.withResolvers<void>();
  await page.route("**/page/tap", async (route) => {
    if (route.request().postDataJSON().decision === "d4") await gate.promise;
    await route.continue();
  });
  try {
    await page.keyboard.press("ArrowLeft");
    await page
      .getByText(/Release notes/)
      .first()
      .waitFor();
    await drag(page, 120, 0, 180, "Still true");
    await page.getByText("Spot check").waitFor();
    await page.keyboard.press("ArrowRight");
    await page.getByText("Saved", { exact: true }).waitFor();
    assert.equal(await page.locator(".caught").count(), 0);
  } finally {
    gate.resolve();
  }
  await page.getByText("All caught up.").waitFor();
  assert.equal(await correction(page), "outdated");
  assert.equal(await correction(page, "d1"), "still true");
  assert.equal(await correction(page, "prices-1"), "still true");
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByText("Spot check").waitFor();
  assert.equal(await correction(page, "prices-1"), undefined);
});

test("redrawing Today keeps the exchange and expanded outage open", async (t) => {
  const page = await phone(t);
  await page.locator(".outage summary").first().click();
  await page.locator(".answering").tap();
  await page.locator("dialog[open]").waitFor();
  await page.evaluate('dispatchEvent(new Event("offline"))');
  assert.equal(await page.locator("dialog[open] em").innerText(), "price list");
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await page.evaluate('dispatchEvent(new Event("offline"))');
  assert.equal(await page.locator(".outage[open]").count(), 1);
});

test("Undo in Decisions invalidates the receipt retained across a Today refresh", async (t) => {
  const page = await phone(t);
  await page.keyboard.press("ArrowRight");
  await page.getByText("Saved", { exact: true }).waitFor();
  const old = await page.locator(".card").elementHandle();
  await page.evaluate('dispatchEvent(new Event("online"))');
  await old?.waitForElementState("hidden");
  await page.getByRole("link", { name: "Decisions" }).click();
  await page.locator('[data-key="list-d4"]').click();
  await page.locator('[data-key="after-d4"]').click();
  await page.locator('[data-key="outdated-d4"][aria-disabled=false]').click();
  await page.locator('[data-key="after-d4"]').waitFor();
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("link", { name: /Today/ }).click();
  await page.locator(".card").waitFor();
  assert.equal(await page.locator('[data-key="undo"]').count(), 0);
  assert.equal(await correction(page), "outdated");
});

test("Said uses the owner’s italic and secondary colour in both themes", async (t) => {
  const page = await phone(t);
  await page.getByRole("link", { name: "Decisions" }).click();
  await page.getByRole("button", { name: /The harbor map opens on the pier/ }).click();
  await page.getByRole("button", { name: "Answering" }).click();
  await page.locator(".open dd:nth-of-type(2) strong").waitFor();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    assert.deepEqual(
      await page
        .locator(".open dd")
        .first()
        .evaluate((el) => {
          const style = el.ownerDocument.defaultView.getComputedStyle(el);
          return [style.fontStyle, style.fontSize, style.color];
        }),
      ["italic", "18px", colorScheme === "light" ? "rgb(100, 100, 100)" : "rgb(163, 163, 163)"],
    );
  }
});

for (const [width, height] of [
  [360, 560],
  [390, 664],
  [390, 844],
] as const) {
  test(`phone fits a long decision at ${width}×${height} before and after a left swipe`, async (t) => {
    const page = await phone(t, { data: "much" });
    await page.evaluate("document.fonts.ready");
    const title = page.locator("#decision");
    if (!(await title.innerText()).startsWith("The tide table")) {
      await page.locator('[data-key="right"]').click();
      await page.getByText("Saved", { exact: true }).waitFor();
    }
    assert.match(await title.innerText(), /^The tide table .*nothing else\.$/s);
    await page.setViewportSize({ width, height });
    const card = page.locator(".card");
    const first = await card.boundingBox();
    assert.ok(first);
    assert.ok(
      await page.evaluate(`(() => {
      const copy=document.querySelector(".copy");
      return copy.scrollHeight>copy.clientHeight && getComputedStyle(copy).maskImage.includes("linear-gradient");
    })()`),
    );
    await card.tap();
    const sheet = page.locator("dialog[open]");
    assert.equal(await sheet.locator("h2").innerText(), await title.innerText());
    assert.match(await sheet.locator(".owner").innerText(), /x{300}/);
    assert.ok((await sheet.locator(".context").innerText()).includes(await title.innerText()));
    await sheet.getByRole("button", { name: "Close" }).tap();
    for (const answered of [false, true]) {
      if (answered) {
        await drag(page, -120);
        await page.getByText("Saved", { exact: true }).waitFor();
        assert.equal(await page.locator(".reasons button").count(), 3);
        assert.equal(await page.locator(".receipt button").innerText(), "Undo");
      }
      assert.deepEqual(await card.boundingBox(), first);
      assert.equal(await page.locator(".answers button").count(), 2);
      assert.equal(await page.locator(".outage").count(), 1);
      assert.ok(
        await page.evaluate(`(() => {
        const box=s=>document.querySelector(s).getBoundingClientRect();
        const bottom=box("nav").top;
        const range=document.createRange();
        range.selectNodeContents(document.querySelector("#decision"));
        const line=range.getClientRects()[0];
        return scrollY===0 && box(".card").top>=box(".outage").bottom &&
          box(".card").top-box(".outage").bottom<=16 &&
          box(".answers").top-box(".card").bottom===32 &&
          line.top>=box("#why").bottom && line.bottom<=box(".copy").bottom &&
          [...document.querySelectorAll("#why,.answers button,.receipt,.receipt button,.reasons button")].every(el=>{
            const r=el.getBoundingClientRect();
            return r.top>=box("header").bottom && r.left>=0 && r.right<=innerWidth && r.height>0 && r.bottom<=bottom;
          });
      })()`),
        width + "×" + height + " answered=" + answered,
      );
    }
  });
}

test("phone header lines up and the shortened outage expands", async (t) => {
  const page = await phone(t);
  await page.setViewportSize({ width: 360, height: 560 });
  await page.evaluate("document.fonts.ready");
  assert.equal(await page.locator("#env").innerText(), "Running");
  assert.ok(
    await page.evaluate(`(() => {
    const [brand,title,state]=[".brand","h1","#env"].map(s=>document.querySelector(s).getBoundingClientRect());
    const outage=document.querySelector(".outage summary");
    return brand.right<=title.left && title.right<state.left && Math.abs(brand.top+brand.bottom-title.top-title.bottom)<=2 && title.bottom>=state.bottom &&
      outage.scrollWidth>outage.clientWidth && getComputedStyle(outage).textOverflow==="ellipsis";
  })()`),
  );
  const summary = page.locator(".outage summary");
  const before = await summary.boundingBox();
  await summary.tap();
  const after = await summary.boundingBox();
  assert.ok(before && after && after.height > before.height);
});

test("the logo loads, and a search that finds nothing has a picture", async (t) => {
  const page = await phone(t);
  const isDrawn = (image: string) =>
    until(page, `document.querySelector(${JSON.stringify(image)})?.naturalWidth > 0`);
  await isDrawn('header img[alt="GroveMemory"]');
  await page.goto(new URL("/#decisions", page.url()).href);
  await page.locator("input[type=search]").fill("zebra crossing");
  await page.getByText("No matches").waitFor();
  await isDrawn(".empty img");
});

test("phone focus outlines only the keyboard answer", async (t) => {
  const page = await phone(t);
  for (const method of ["touch", "click", "key"]) {
    if (method === "touch") await drag(page, -120);
    else if (method === "click") await page.locator('[data-key="undo"]').click();
    else await page.keyboard.press("ArrowRight");
    await page
      .locator(method === "click" ? "#decision" : ".receipt")
      .filter({ hasText: method === "click" ? "Harbor is not published" : "Saved" })
      .waitFor();
    await page.locator(".card:focus").waitFor();
    assert.equal(
      await page.evaluate('getComputedStyle(document.querySelector(".card")).outlineStyle'),
      method === "key" ? "solid" : "none",
    );
  }
});

test("phone drag separates the stamp, shades the trailing edge and raises both cards", async (t) => {
  const page = await phone(t);
  const backs = () =>
    page.evaluate(`[...document.querySelectorAll(".back")].map(el=>{
    const m=new DOMMatrix(getComputedStyle(el).transform);
    return [m.f,m.a];
  })`);
  assert.deepEqual(await backs(), [
    [16, 0.92],
    [8, 0.96],
  ]);
  for (const dx of [40, -40]) {
    await page.mouse.move(180, 225);
    await page.mouse.down();
    await page.mouse.move(180 + dx, 225);
    await page.locator(".dragging").waitFor();
    assert.deepEqual(await backs(), [
      [12, 0.94],
      [4, 0.98],
    ]);
    const gradient = String(
      await page.evaluate('getComputedStyle(document.querySelector(".card")).backgroundImage'),
    );
    assert.ok(gradient.includes(dx > 0 ? "to right" : "to left"), gradient);
    assert.match(gradient, /0\.1\).*66\.67%/);
    assert.ok(
      await page.evaluate(`(() => {
      const stamp=document.querySelector(".stamp");
      const origin=document.querySelector(".origin");
      const copy=document.querySelector(".copy");
      return stamp.offsetTop>stamp.parentElement.offsetHeight/2 &&
        Math.abs(stamp.offsetTop+stamp.offsetHeight-copy.offsetTop-copy.offsetHeight)<=1 &&
        stamp.offsetTop+stamp.offsetHeight<=origin.offsetTop &&
        (stamp.offsetLeft===origin.offsetLeft)===${dx > 0};
    })()`),
    );
    await page.mouse.up();
    await page.evaluate("Promise.all(document.getAnimations().map(a=>a.finished))");
    assert.equal(await page.locator("dialog[open]").count(), 0);
  }
});

test("phone rings draw in order unless motion is reduced and Today loses its badge", async (t) => {
  const page = await phone(t);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.locator(".caught").waitFor();
  assert.equal(await page.locator("nav b").count(), 0);
  assert.equal((await page.locator(".caught svg").boundingBox())?.width, 150);
  assert.equal(await page.locator(".caught path").count(), 7);
  assert.ok(
    await page.evaluate(`[...document.querySelectorAll(".caught path")].every(path=>{
    const box=path.getBBox();
    return box.width!==box.height && (!path.previousElementSibling || box.width>path.previousElementSibling.getBBox().width);
  })`),
  );
  assert.deepEqual(
    await page.evaluate(`[...document.querySelectorAll(".caught path")].map(p=> {
    const style=getComputedStyle(p);
    return style.animationName==="none"?null:style.animationDelay;
  })`),
    [null, null, null, null, "0s", "0.3s", "0.6s"],
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.ok(
    await page.evaluate(
      `[...document.querySelectorAll(".caught path")].every(p=>getComputedStyle(p).animationName==="none" && getComputedStyle(p).strokeDasharray==="none")`,
    ),
  );
});

for (const [width, height, outages] of [
  [360, 560, 2],
  [844, 390, 1],
] as const) {
  test(`phone fits the reasons above navigation after expanding an outage at ${width}×${height}`, async (t) => {
    const page = await phone(t);
    await page.setViewportSize({ width, height });
    if (outages === 2) {
      await page.route("**/page/overview?*", async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.ongoing.push({ ...json.ongoing[0], id: "second" });
        await route.fulfill({ response, json });
      });
      await page.reload();
    }
    await page.locator(".outage summary").first().tap();
    await page.keyboard.press("ArrowLeft");
    await page.getByText("Saved", { exact: true }).waitFor();
    assert.equal(await page.locator(".outage").count(), outages);
    assert.equal(await page.locator(".outage[open]").count(), 1);
    assert.equal(await page.locator(".reasons button").count(), 3);
    const clear = await page.evaluate(`(() => {
      scrollTo(0, document.body.scrollHeight);
      const bar = document.querySelector("nav").getBoundingClientRect();
      return [...document.querySelectorAll(".reasons button")].every(button =>
        button.getBoundingClientRect().bottom <= bar.top);
    })()`);
    assert.ok(clear);
  });
}

test("phone drag keeps both lines of the release decision visible", async (t) => {
  const page = await phone(t);
  await page.setViewportSize({ width: 360, height: 560 });
  await page.keyboard.press("ArrowLeft");
  await page.getByText("Saved", { exact: true }).waitFor();
  await page.evaluate("document.fonts.ready");
  assert.equal(await page.locator("#decision").innerText(), "Release notes are one paragraph.");
  const height = () => page.evaluate<number>('document.querySelector(".copy").clientHeight');
  const resting = await height();
  const box = await page.locator(".card").boundingBox();
  assert.ok(box);
  await page.mouse.move(180, box.y + 80);
  await page.mouse.down();
  for (const x of [220, 140]) {
    await page.mouse.move(x, box.y + 80);
    await page.locator(".dragging .stamp").waitFor();
    assert.equal(await height(), resting);
    const decision = await page.evaluate<number>(
      'document.querySelector("#decision").offsetHeight',
    );
    assert.ok(decision <= resting - 10);
  }
  await page.mouse.up();
});

test("Activity wrapping aligns with the first word and outage advice has its own line", async (t) => {
  const page = await phone(t);
  await page.getByRole("link", { name: "Activity" }).click();
  await page.getByRole("button", { name: "Trouble", exact: true }).click();
  await page.locator(".weekly").click();
  await page.locator(".chart svg").waitFor({ state: "visible" });
  await page.locator(".weekly").click();
  for (const width of [360, 760]) {
    await page.setViewportSize({ width, height: 740 });
    await page.evaluate("document.fonts.ready");
    const layout = (await page.evaluate(`(() => {
      let wraps = 0, recovered = 0, advice = 0;
      for(const row of document.querySelectorAll("main .row")) {
        const event = row.querySelector(".event");
        const left = event.getBoundingClientRect().left;
        for(const child of event.children) {
          if(child.matches(".citation > time")) {
            if(child.getBoundingClientRect().right!==event.getBoundingClientRect().right) throw Error("Time misaligned");
            continue;
          }
          const range = document.createRange();
          range.selectNodeContents(child);
          const lines = new Map();
          for(const rect of range.getClientRects()) {
            if(!rect.width) continue;
            const y = Math.round(rect.top);
            lines.set(y,Math.min(lines.get(y) ?? Infinity,rect.left));
          }
          if([...lines.values()].some(x => Math.abs(x-left)>1)) throw Error(child.textContent);
          if(lines.size>1) wraps++;
        }
        const times = event.querySelector(".interval");
        if(!times) continue;
        if(times.textContent.includes("Recovered")) {
          if(!times.querySelector("time") || times.scrollWidth>times.clientWidth ||
              times.offsetHeight>Math.ceil(parseFloat(getComputedStyle(times).lineHeight))) throw Error(times.textContent);
          recovered++;
        }
        if(times.textContent.includes("Still happening")) {
          if(!(times.nextElementSibling?.getBoundingClientRect().top >= times.getBoundingClientRect().bottom)) throw Error("Advice overlaps");
          advice++;
        }
      }
      return {wraps,recovered,advice};
    })()`)) as { wraps: number; recovered: number; advice: number };
    assert.ok(layout.wraps > 0);
    assert.equal(layout.recovered, 1);
    assert.equal(layout.advice, 1);
  }
});

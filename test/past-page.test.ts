import assert from "node:assert/strict";
import { get } from "node:http";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { servePast } from "../src/past-page.ts";
import { home } from "./helpers/setup.ts";

test("only the printed loopback host, secret path and same site can read the page or assets", async (t) => {
  const { env } = await home(t);
  const { server, url } = await servePast(env);
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  assert.equal(address.address, "127.0.0.1");
  const { origin, pathname } = new URL(url);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(await page.text(), /Past sessions/);
  for (const suffix of ["", "style.css", "familjen.woff2"]) {
    for (const [prefix, headers] of [
      ["/", {}],
      ["/incorrect/", {}],
      [pathname, { host: "localhost:" + address.port }],
      [pathname, { origin: "https://outside.invalid" }],
      [pathname, { origin: "null" }],
      [pathname, { "sec-fetch-site": "cross-site" }],
      [pathname, { "sec-fetch-site": "same-site" }],
      [pathname, { referer: "https://outside.invalid/" }],
    ] as const) {
      const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
        get(origin + prefix + suffix, { headers }, resolve).on("error", reject);
      });
      assert.equal(response.statusCode, 403);
      assert.equal(await text(response), "");
    }
  }
  for (const origin of ["https://outside.invalid", "null"]) {
    const response = await fetch(url, { method: "POST", headers: { origin }, body: "query=glaze" });
    assert.equal(response.status, 403);
    assert.equal(await response.text(), "");
  }
});

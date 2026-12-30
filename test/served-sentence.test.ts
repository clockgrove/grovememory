import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Checker } from "../src/check.ts";
import { createPage } from "../src/page.ts";
import { createPageData } from "../src/page-data.ts";
import { readPageFiles } from "../src/page-files.ts";
import { madeUp } from "../src/page-made-up.ts";
import { ServedRecord } from "../src/served-record.ts";
import { LocalFolder } from "../src/storage.ts";

const addition = { id: "pond", text: "Keep the reeds.", applies: ["garden"] };
const wording = { id: "edit", decision: "pond", text: "Keep the tall reeds.", sampled: true };

async function start(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), "served-sentence-"));
  t.after(() => rm(folder, { recursive: true }));
  return openPage(new LocalFolder(folder));
}

async function openPage(files: LocalFolder) {
  const record = await ServedRecord.open(
    files,
    new Checker(),
    async () => {},
    () => () => {},
  );
  const data = createPageData({ ...(await madeUp("none", new Date())), record });
  const page = createPage({
    files: await readPageFiles(),
    data: () => data,
    identify: async () => ({ owner: true }),
  });
  const origin = "https://memory.example";
  const post = (route: string, body: unknown) =>
    page(
      new Request(origin + "/page/" + route, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const save = async (route: string, body: typeof addition | typeof wording) => {
    const response = await post(route, body);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { saved: body.id });
  };
  return { record, post, save, files };
}

for (const [route, body] of [
  ["add", addition],
  ["reword", wording],
] as const) {
  test(`the server saves ${route} retries once`, async (t) => {
    const { record, save } = await start(t);
    if (route === "reword") await save("add", addition);
    await save(route, body);
    const first = await record.settled();
    assert.deepEqual(
      first.map((item) => item.id).sort(),
      route === "add" ? ["pond"] : ["edit", "pond"],
    );
    await save(route, body);
    assert.deepEqual(await record.settled(), first);
  });
}

test("the server refuses a different decision under a saved id", async (t) => {
  const { record, post, save } = await start(t);
  await save("add", addition);
  await save("reword", wording);
  const first = await record.settled();
  assert.equal((await post("add", { ...addition, text: "Cut the reeds." })).status, 409);
  assert.equal((await post("add", { ...addition, applies: "everywhere" })).status, 409);
  assert.equal((await post("reword", { ...wording, sampled: false })).status, 409);
  assert.deepEqual(await record.settled(), first);
});

const tap = { id: "tap", decision: addition.id, says: "outdated", sampled: false };

test("owner retry refuses a different tap under a used id", async (t) => {
  const { post, save } = await start(t);
  await save("add", addition);
  assert.equal((await post("tap", tap)).status, 200);
  assert.equal((await post("tap", { ...tap, says: "wrong" })).status, 409);
  assert.equal((await post("tap", { ...tap, id: addition.id })).status, 409);
});

test("owner retry accepts the same tap but refuses a change to sampled alone", async (t) => {
  const { record, post, save } = await start(t);
  await save("add", addition);
  assert.equal((await post("tap", tap)).status, 200);
  const first = await record.settled();
  assert.equal((await post("tap", tap)).status, 200);
  assert.equal((await post("tap", { ...tap, sampled: true })).status, 409);
  assert.deepEqual(await record.settled(), first);
});

test("retrying a spot check from Decisions preserves the sampled tap", async (t) => {
  const { tap: answer, taps } = await import(
    new URL("../src/page/memory.js", import.meta.url).href
  );
  const { record, post, save } = await start(t);
  await save("add", addition);
  t.after(() => {
    taps.delete(addition.id);
  });
  let loseReply = true;
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    const response = await post(path.slice("/page/".length), JSON.parse(String(init.body)));
    if (loseReply) {
      loseReply = false;
      throw new Error("Lost reply");
    }
    return response;
  });

  const submit = (sampled: boolean) =>
    answer(addition.id, { says: "still true", sampled }, () => {});
  assert.equal(await submit(true), undefined);
  const first = await record.settled();
  const pending = taps.get(addition.id);
  assert.ok(pending);
  assert.ok(first.some((item) => item.id === pending.id));
  assert.equal((await submit(false))?.id, pending.id);
  assert.deepEqual(await record.settled(), first);
});

test("owner retry refuses an undo when another write has its id", async (t) => {
  const { record, post, save } = await start(t);
  await save("add", addition);
  await save("reword", { ...wording, id: addition.id + "-undone" });
  const first = await record.settled();
  assert.equal((await post("undo", { id: addition.id })).status, 409);
  assert.deepEqual(await record.settled(), first);
});

test("the server saves retries after feeder redaction", async (t) => {
  const { record, save, files } = await start(t);
  const add = { ...addition, text: "Keep Fern Marsh." };
  const edit = { ...wording, text: "Keep Fern Marsh open." };
  await save("add", add);
  await save("reword", edit);
  for (const item of await record.settled()) {
    const text = item.text.replace("Fern Marsh", "[private:abcdef1234]");
    assert.equal(await record.put({ ...item, text }), "changed");
    assert.equal(
      await record.put({ ...item, text: text.replace("abcdef1234", "1234abcdef") }),
      "changed",
    );
  }
  const redacted = await record.settled();
  const retry = await openPage(files);
  await retry.save("add", add);
  await retry.save("reword", edit);
  assert.equal((await retry.post("add", { ...add, text: "Keep Birch Marsh." })).status, 409);
  assert.equal((await retry.post("add", { ...add, applies: "everywhere" })).status, 409);
  assert.equal((await retry.post("reword", { ...edit, sampled: false })).status, 409);
  assert.deepEqual(await retry.record.settled(), redacted);
  assert.deepEqual(await files.list("sentences"), ["sentences/edit", "sentences/pond"]);
  await retry.record.erase(add.id);
  assert.deepEqual(await files.list("sentences"), []);
});

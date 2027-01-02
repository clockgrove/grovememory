import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { home } from "./helpers/setup.ts";

const decisions = "made-up-value\neverything\n2\n";
const read = (file: string) => readFile(file, "utf8");

test("entry 4 setup explains sharing and asks once with yes as the default", async (t) => {
  const h = await home(t);
  const out = h.setup("decisions\n" + decisions + "\n", 0, false, true);
  assert.match(out, /Connected sessions hear what you type in other sessions/);
  assert.equal(out.match(/Connect new sessions automatically\? \[Y\/n\]/g)?.length, 1);
  const saved = async () => JSON.parse(await read(h.config));
  assert.deepEqual(await saved(), { since: "all", limit: 2, autoConnect: true });
  h.setup("no\n");
  assert.deepEqual(await saved(), { since: "all", limit: 2, autoConnect: false });
  h.setup("y\n");
  assert.equal((await saved()).autoConnect, true);
});

test("entry 6 checking a decisions installation leaves an unanswered choice alone", async (t) => {
  const h = await home(t);
  h.setup(decisions + "y\n");
  const old = JSON.stringify({ since: "all", limit: 2 });
  await writeFile(h.config, old);
  const out = h.setup("", 0, true);
  assert.doesNotMatch(out, /Connect new sessions automatically/);
  assert.match(out, /Run grovememory connect on in your agent session\.\s*$/);
  assert.equal(await read(h.config), old);
});

test("entry 7 search only asks before turning off decisions in a terminal", async (t) => {
  const h = await home(t);
  h.setup(decisions + "n\n");
  const before = await read(h.config);
  const declined = h.setup("search\n\n", 1, false, true);
  assert.match(declined, /Turn off decisions.*\[y\/N\]/);
  assert.equal(await read(h.config), before);
  h.setup("search\nyes\n", 0, false, true);
  assert.deepEqual(JSON.parse(await read(h.config)), { searchOnly: true });
});

test("entry 7 unattended setup requires explicit consent to turn off decisions", async (t) => {
  const h = await home(t);
  h.setup(decisions + "y\n");
  const files = () => Promise.all([h.config, h.unit, h.hooks].map(read));
  const before = await files();
  assert.match(h.cli(["setup", "--search-only"], 1), /--search-only --turn-off-decisions/);
  assert.deepEqual(await files(), before);
  h.cli(["setup", "--search-only", "--turn-off-decisions"]);
  assert.deepEqual(JSON.parse(await read(h.config)), { searchOnly: true });
  assert.match(await read(h.unit), /--search-only/);
});

test("entry 9 only manual connections need a connect command on the last line", async (t) => {
  const h = await home(t);
  assert.match(
    h.setup(decisions + "no\n"),
    /Ready\..*Run grovememory connect on in your agent session\.\s*$/,
  );
  assert.match(h.setup("yes\n"), /Ready\.\s*$/);
  assert.match(h.setup("", 0, true), /Ready\.\s*$/);
  const search = h.cli(["setup", "--search-only", "--turn-off-decisions"]);
  assert.match(search, /Ready\.[^\n]*\s*$/);
  assert.doesNotMatch(search, /connect on/);
});

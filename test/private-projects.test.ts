import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openHolding } from "../src/holding.ts";
import { dueOnGitHub, repositoriesOf } from "../src/events.ts";
import { Project, projectName } from "../src/items.ts";
import { openRecord, openRedactor } from "../src/open.ts";
import { writeSentence } from "../src/owner.ts";
import { Ready } from "../src/ready.ts";
import { projectNames } from "../src/redact.ts";
import { TEST_KEY, testRedactor } from "./helpers/redactor.ts";
import { day, said } from "./helpers/items.ts";

test("listed projects agree in the record, retries and what holds", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "projects-"));
  t.after(() => rm(root, { recursive: true }));
  const settings = join(root, "settings"),
    folder = join(root, "record");
  await mkdir(settings);
  await writeFile(join(settings, "remove.txt"), "Quarry\n");
  const env = { GROVEMEMORY_DIR: folder, GROVEMEMORY_CONFIG_DIR: settings };
  const unexpected = async (): Promise<never> =>
    assert.fail("project names must not reach a model");
  const record = openRecord(
    env,
    openRedactor(env, { answer: unexpected, choose: unexpected, chooseEach: unexpected }),
  );
  const project = "east-quarry",
    other = "quarrying";
  const originals = said(
    "paint",
    1,
    { text: "123", applies: [project] },
    {
      session: "1",
      project,
      worked: [project, other],
      renamed: [{ was: "old-quarry", now: project }],
    },
  ).map(({ receivedAt: _, ...item }) => item);
  for (const item of originals) await record.add(item);
  await record.finishChanges();
  const message = await record.get("m-paint");
  assert.ok(message?.kind === "message");
  const name = Project.parse(message.project);
  assert.match(name, /^-[a-f0-9]{10}-$/);
  assert.deepEqual(message.worked, [name, other]);
  assert.equal(message.renamed?.[0]?.now, name);
  assert.notEqual(message.renamed?.[0]?.was, name);
  assert.doesNotMatch(JSON.stringify(message.renamed), /quarry/);
  const decision = await record.get("paint");
  assert.ok(decision?.kind === "decision");
  assert.deepEqual(decision.applies, [name]);
  const addition = { id: "more", text: "456", applies: [project] as [string] };
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await writeSentence(record, addition), { saved: "more" });
  assert.deepEqual(await record.redo(originals), { failures: {}, changed: 0 });
  const ready = new Ready(folder);
  await ready.make(record);
  assert.deepEqual(
    ready
      .held([name])
      ?.get(name)
      ?.map(({ entry }) => entry.id)
      .sort(),
    ["more", "paint"],
  );
  const view = await (await openHolding(env)).list([project], 10000);
  assert.deepEqual(view.decisions.sort(), ["more", "paint"]);
  assert.ok(view.text.includes(name));
  assert.doesNotMatch(view.text, /quarry/);
  assert.doesNotMatch(JSON.stringify(await openRecord(env).items()), /east-quarry|old-quarry/);
});

test("removal phrases match project spelling across separators", () => {
  const project = projectNames(TEST_KEY, ["Blue Quarry", "O'Hara"]);
  for (const name of ["Blue Quarry", "blue_quarry", "east.blue.quarry", "o'hara-site", "o_hara"]) {
    assert.match(project(projectName(name)), /^-[a-f0-9]{10}-$/, name);
  }
  assert.equal(project("blue-quarrying"), "blue-quarrying");
});

test("GitHub readers schedule events under the saved project name", () => {
  const project = projectNames(TEST_KEY, ["Quarry"]);
  const repo = { id: "1", address: "grove/east-quarry" };
  const repos = repositoriesOf([["east-quarry", repo]], project);
  const name = project("east-quarry");
  const items = said("wait", 1, { lasts: "until", until: "the gate opens", applies: [name] });
  assert.deepEqual(
    dueOnGitHub(items, repos, day(4)).map((one) => one.missing),
    [[name], [name], [name]],
  );
});

test("redo restores released projects in decisions from original messages", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "released-"));
  t.after(() => rm(root, { recursive: true }));
  const env = { GROVEMEMORY_DIR: root };
  const record = openRecord(env, testRedactor({ remove: ["quarry"] }));
  const project = "east-quarry";
  const originals = said("paint", 1, { applies: [project] }, { project }).map(
    ({ receivedAt: _, ...item }) => item,
  );
  for (const item of originals) await record.add(item);
  await record.finishChanges();
  const reopened = openRecord(env, testRedactor());
  assert.deepEqual(await reopened.redo(originals.filter((item) => item.kind === "message")), {
    changed: 2,
    failures: {},
  });
  const decision = await reopened.get("paint");
  assert.ok(decision?.kind === "decision");
  assert.deepEqual(decision.applies, [project]);
  await new Ready(root).make(reopened);
  assert.deepEqual((await (await openHolding(env)).list([project], 10000)).decisions, ["paint"]);
});

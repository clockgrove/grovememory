import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { dream, noteSteps, type Step } from "../src/dream.ts";
import { Meter } from "../src/meter.ts";
import { nameFinder } from "../src/names.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { Event, Usage } from "../src/usage.ts";
import { testRedactor } from "./helpers/redactor.ts";

async function run(t: TestContext, model: string, failFirst = false) {
  const dir = await mkdtemp(join(tmpdir(), "spending-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const record = new MemoryRecord(new LocalFolder(join(dir, "record")), testRedactor());
  const usage = new Usage(new LocalFolder(join(dir, "usage")), "feeder");
  const meter = new Meter();
  let calls = 0;
  let characters = 0;
  const models = meter.counted({
    async answer(name, { instructions, prompt, schema }) {
      characters += instructions.length + prompt.length;
      calls++;
      if (failFirst && calls === 1) throw new Error("first part failed");
      await setImmediate();
      meter.spent(name, 0.25);
      return schema.parse({ found: [] });
    },
    choose: async () => assert.fail(),
    chooseEach: async () => assert.fail(),
  });
  const finder = nameFinder(models, { GROVEMEMORY_NAME_FINDER: model });
  const ran: string[] = [];
  const step = (name: string, run: Step["run"]): Step => ({
    name,
    of: "messages",
    models: [model],
    waiting: () => 0,
    async run(progress) {
      ran.push(name);
      await run(progress);
    },
  });
  const result = await dream(
    [
      step("names", async () => {
        if (failFirst) await assert.rejects(finder.find("shed ".repeat(1300)), /first part failed/);
        else await finder.find("the shed");
      }),
      step("reading", async () => {}),
      step("sessions", async () => {}),
    ],
    record,
    meter,
  );
  assert.equal(result.report.stopped, undefined);
  assert.deepEqual(ran, ["names", "reading", "sessions"]);
  assert.equal(result.report.usd, 0.25);
  const expected = [{ model, calls: failFirst ? 2 : 1, characters, usd: 0.25 }];
  const spending = (await record.items()).filter((item) => item.kind === "spending");
  assert.deepEqual(
    spending.map(({ step, models }) => ({ step, models })),
    [{ step: "names", models: expected }],
  );
  await noteSteps(usage, result);
  const { events } = await usage.events();
  const steps = events.filter((event) => event.kind === "dream_step");
  assert.deepEqual(steps.find((event) => event.step === "names")?.models, expected);
  assert.deepEqual(
    steps.flatMap((event) => event.models),
    expected,
  );
}

for (const model of ["maker/reader:fast", "maker/reader_small"])
  test(`dream preserves model identifiers in spending and usage for ${model}`, (t) =>
    run(t, model));

test("a late name check is charged once to its step and later steps run", (t) =>
  run(t, "maker/reader", true));

test("model identifiers in usage exclude drive paths and nested paths", () => {
  const charge = {
    at: "2026-01-01T00:00:00.000Z",
    source: "hook",
    v: 1,
    kind: "hook_charge",
    saved: true,
    call: "call-1",
    usd: 0.25,
  };
  assert.ok(Event.safeParse({ ...charge, model: "maker/reader_small:fast" }).success);
  for (const model of ["c:/shed", "shed/paint/green"])
    assert.ok(!Event.safeParse({ ...charge, model }).success);
});

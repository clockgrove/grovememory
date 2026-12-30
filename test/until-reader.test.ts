import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { READERS } from "../src/read-message.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

// Script only the model judgement. Exercise the writer prompt, conversion and both stored items.
async function read(
  t: TestContext,
  text: string,
  untilAt?: string,
  saidAt = "2031-03-09T07:50:12.345Z",
) {
  const previous = process.env.GROVEMEMORY_TIME_ZONE;
  process.env.GROVEMEMORY_TIME_ZONE = "America/Los_Angeles";
  t.after(() => {
    if (previous === undefined) delete process.env.GROVEMEMORY_TIME_ZONE;
    else process.env.GROVEMEMORY_TIME_ZONE = previous;
  });
  const folder = await mkdtemp(join(tmpdir(), "limit-"));
  t.after(() => rm(folder, { recursive: true }));
  const record = new MemoryRecord(new LocalFolder(folder), testRedactor());
  await record.add({ kind: "message", id: "m", session: "shed", text, saidAt });
  const { models, asked } = scripted({
    writes: {
      [text]: [{ lasts: "until", until: text, ...(untilAt && { untilAt }), holdsBack: true }],
    },
  });
  let instructions = "";
  const answer = models.answer;
  models.answer = (model, ask) => {
    if (model === READERS.writer) instructions = ask.instructions;
    return answer(model, ask);
  };
  await writeDecisions(record, search, models);
  const items = await record.items();
  const reading = items.find((one) => one.kind === "reading");
  const decision = items.find((one) => one.kind === "decision");
  assert.ok(reading && decision);
  assert.equal(decision.until, text);
  assert.equal(reading.decisions[0]?.untilAt, decision.untilAt);
  return { decision, instructions, input: asked.find((one) => one.what === "write")?.input };
}

test("span runs from the exact message instant and a night ends next morning", async (t) => {
  const span = await read(t, "Hold merges for twenty minutes", "PT20M");
  assert.equal(span.decision.untilAt, "2031-03-09T08:10:12.345Z");
  const night = await read(t, "Hold merges tonight", "2031-03-08 night");
  assert.equal(night.decision.untilAt, "2031-03-09T13:00:00.000Z");
});

test("expected release tonight stays an event in the writer instructions and record", async (t) => {
  const { instructions, decision } = await read(
    t,
    "Hold the gate for the release we expect tonight",
  );
  assert.match(
    instructions,
    /untilAt.*takes work, a decision or anything expected or planned for a time.*give null/,
  );
  assert.equal("untilAt" in decision, false);
});

test("future local hours alone survive and the reader sees the local Saturday", async (t) => {
  const at = "2031-03-09T07:50:00.000Z";
  for (const value of ["2031-03-08T23:50", "2031-03-08T22:30", "2031-02-30", "bad"]) {
    const { decision, input } = await read(t, "Wait until the hour", value, at);
    assert.equal(decision.untilAt, undefined);
    assert.equal(input.timeZone, "America/Los_Angeles");
    assert.deepEqual(input.thread, [
      { message: 1, at: "2031-03-08T23:50:00", weekday: "Saturday", person: "Wait until the hour" },
    ]);
  }
  assert.equal(
    (await read(t, "Wait until midnight", "2031-03-09T00:00", at)).decision.untilAt,
    "2031-03-09T08:00:00.000Z",
  );
});

test("summer time starts during the named Sunday and the local day runs to midnight", async (t) => {
  const { decision, input } = await read(t, "Wait through Sunday", "2031-03-09");
  assert.equal(input.thread[0].weekday, "Saturday");
  assert.equal(input.thread[0].at, "2031-03-08T23:50:12.345");
  assert.equal(decision.untilAt, "2031-03-10T07:00:00.000Z");
});

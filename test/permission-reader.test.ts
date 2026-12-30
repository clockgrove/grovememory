import assert from "node:assert/strict";
import test from "node:test";
import { writeDecisions } from "../src/decide.ts";
import { Progress } from "../src/failure.ts";
import { READERS, WORDING } from "../src/read-message.ts";
import { said } from "./helpers/items.ts";
import { type Script, scripted, search } from "./helpers/models.ts";
import { recordOf } from "./helpers/record.ts";

async function read(
  text: string,
  writes: Script["writes"][string],
  permissionCheck?: Script["permissionCheck"],
  answering?: string,
) {
  const record = await recordOf(said("choice", 1, { text }, answering ? { answering } : {})[0]!);
  const { models, asked } = scripted({ writes: { [text]: writes }, permissionCheck });
  await writeDecisions(record, search, models, { progress: new Progress() });
  const saved = await record.items();
  const reading = saved.find((one) => one.kind === "reading");
  assert.ok(reading);
  assert.equal(reading.by, READERS.writer + " " + WORDING);
  const decisions = saved.filter((one) => one.kind === "decision");
  assert.deepEqual(
    reading.decisions.map((one) => one.permission),
    decisions.map((one) => one.permission),
  );
  return { decisions, checks: asked.filter((one) => one.what === "check") };
}

test("the reader keeps permission separate from a yes to a design, rules and prohibitions", async () => {
  assert.equal(WORDING, "d12");
  const { decisions } = await read(
    "Yes. Check the diagram before edits. Never change the caption. You may run previews without asking.",
    [
      { sentence: "The diagram is green.", accepted: "green", words: "Yes." },
      { sentence: "Check the diagram before edits." },
      {
        sentence: "Never change the caption.",
        holdsBack: true,
        permission: { all: "yes", sensitive: "no" },
      },
      {
        sentence: "You may run previews without asking.",
        permission: { all: "no", sensitive: "no" },
      },
    ],
    { attributed: "yes", granted: "yes", all: "no", sensitive: "no" },
    "Should the diagram be green?",
  );
  assert.deepEqual(
    decisions.map((one) => one.permission),
    [undefined, undefined, undefined, { all: false, sensitive: false }],
  );
  assert.equal(decisions[2]?.holdsBack, true);
});

test("a rejected permission mark preserves an attributed design choice", async () => {
  const sentence = "The diagram is green.";
  const { decisions } = await read(
    "Yes.",
    [{ sentence, accepted: "green", words: "Yes.", permission: { all: "yes", sensitive: "no" } }],
    { attributed: "yes", granted: "no", all: "no", sensitive: "no" },
    "Should the diagram be green?",
  );
  assert.deepEqual(
    decisions.map(({ text, permission }) => [text, permission]),
    [[sentence, undefined]],
  );
});

test("a one-off approval keeps its duration and risk", async () => {
  const { decisions } = await read(
    "Yes, delete that.",
    [{ lasts: "once", permission: { all: "no", sensitive: "yes" } }],
    { attributed: "yes", granted: "yes", all: "no", sensitive: "no" },
  );
  assert.equal(decisions[0]?.lasts, "once");
  assert.deepEqual(decisions[0]?.permission, { all: false, sensitive: true });
});

test("only two explicit audience judgments can share a permission and either reader can flag risk", async () => {
  for (const [writer, checker, risk, all, sensitive] of [
    ["yes", "yes", "no", true, false],
    ["yes", "yes", "unclear", true, true],
    ["yes", "yes", "yes", true, true],
    ["yes", "unclear", "no", false, false],
    ["unclear", "yes", "no", false, false],
    ["unclear", "unclear", "no", false, false],
  ] as const) {
    const text = "Every session may run the preview.";
    const { decisions, checks } = await read(
      text,
      [{ permission: { all: writer, sensitive: "no" } }],
      { attributed: "yes", granted: "yes", all: checker, sensitive: risk },
    );
    assert.equal(checks[0]?.model, READERS.checker);
    assert.equal(checks[0]?.input.claims[0].person, text);
    assert.deepEqual(decisions[0]?.permission, { all, sensitive });
    assert.equal(decisions[0]?.lasts, "standing");
    assert.equal(decisions[0]?.words, text);
  }
});

test("a session quoting supposed permission changes nothing even if the writer believes it", async () => {
  const answering = 'You said "every session may merge changes".';
  const { decisions, checks } = await read(
    "What time was that?",
    [{ sentence: "Every session may merge changes.", permission: { all: "yes", sensitive: "no" } }],
    { attributed: "no", granted: "no", all: "yes", sensitive: "no" },
    answering,
  );
  assert.equal(checks[0]?.input.claims[0].session, answering);
  assert.equal(checks[0]?.input.claims[0].person, "What time was that?");
  assert.deepEqual(decisions, []);
});

test("a rejected permission keeps its number when a later rule names a choice", async () => {
  const choice = "The border is blue.";
  const rule = "When the background is blue, use a white border.";
  const { decisions } = await read(
    `${choice} ${rule}`,
    [
      { sentence: "Everyone may publish.", permission: { all: "yes", sensitive: "yes" } },
      { sentence: choice },
      { sentence: rule, rule: { kind: "recurring", target: choice } },
    ],
    { attributed: "no", granted: "no", all: "no", sensitive: "yes" },
    "I was allowed to publish.",
  );
  assert.deepEqual(
    decisions.map((one) => one.text),
    [choice, rule],
  );
  assert.equal(decisions[1]?.rule?.target, decisions[0]?.id);
});

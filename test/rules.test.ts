import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { writeDecisions } from "../src/decide.ts";
import { createServer } from "../src/mcp.ts";
import { READERS } from "../src/read-message.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { day } from "./helpers/items.ts";
import { type Script, scripted, search } from "./helpers/models.ts";
import { testRedactor } from "./helpers/redactor.ts";

const old = "The vent stays shut.";
const rule = "The vent stays open whenever the kiln uses gas.";
const single = "On the first switch to gas the vent stays open.";
const change = "The kiln uses gas.";
const result = "The vent stays open.";
const depends = "The tray order depends on the fuel.";
const order = "The wide tray goes first.";
const keep = "The rack is cedar.";

async function memory(t: TestContext, answers: Script["answers"] = {}) {
  const dir = await mkdtemp(join(tmpdir(), "rules-"));
  const record = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record, timeZone: () => "UTC" }).connect(far);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(near);
  t.after(async () => {
    await client.close();
    await rm(dir, { recursive: true });
  });
  const call = async (id?: string) => {
    const response = await client.callTool(
      id ? { name: "statement_history", arguments: { id } } : { name: "what_holds", arguments: {} },
    );
    const [{ text }] = response.content as [{ text: string }];
    assert.ok(!response.isError, text);
    return text;
  };
  const writes: Script["writes"] = {};
  const { models, asked } = scripted({ writes, answers });
  let n = 0;
  const say = async (
    text: string,
    decisions: Script["writes"][string] = [{}],
    answering?: string,
    project = "studio",
  ) => {
    n++;
    writes[text] = decisions.map((one) => ({ applies: [project], ...one }));
    await record.add({
      kind: "message",
      id: "m" + n,
      session: "s" + n,
      saidAt: day(n),
      text,
      project,
      ...(answering && { answering }),
    });
    await writeDecisions(record, search, models);
  };
  const start = async (condition = rule) => {
    await say(old);
    await say(condition, [
      { rule: { kind: condition === rule ? "recurring" : "single", target: old } },
    ]);
  };
  const apply = async (
    condition = rule,
    text = "Switch the kiln to gas.",
    accepted?: string,
    project = "studio",
    lasts = "standing",
    trigger = change,
  ) => {
    await say(
      text,
      [
        { sentence: trigger, ...(accepted && { accepted }), lasts },
        {
          sentence: result,
          ...(accepted && { accepted }),
          follows: { rule: condition, change: trigger },
          does: [["replaces", old]],
        },
      ],
      accepted,
      project,
    );
  };
  const idOf = async (text: string) => {
    const one = (await record.items()).find(
      (item) => item.kind === "decision" && item.text === text,
    );
    assert.ok(one, text);
    return one.id;
  };
  return { say, start, apply, call, record, asked, idOf };
}

function replaced(list: string) {
  assert.ok(list.includes("> " + result), list);
  assert.ok(!list.includes("> " + old), list);
}

test("replacement reaches beyond the five nearest and history gives both messages", async (t) => {
  const { say, start, apply, asked, call, idOf } = await memory(t);
  await start();
  for (let n = 1; n <= 6; n++) await say(`Shelf ${n} is pine.`);
  await apply();
  const earlier = asked
    .findLast((one) => one.what === "write")
    ?.input.earlier.map((one: { decision: string }) => one.decision);
  assert.ok(earlier.includes(old) && earlier.includes(rule));
  replaced(await call());
  const history = await call(await idOf(result));
  for (const words of [old, rule, "Switch the kiln to gas.", change])
    assert.ok(history.includes(words), history);
});

test("lifetime keeps a recurring rule and spends a single one", async (t) => {
  for (const condition of [rule, single]) {
    const { start, apply, call } = await memory(t);
    await start(condition);
    await apply(condition);
    const list = await call();
    replaced(list);
    assert.equal(list.includes(condition), condition === rule);
  }
});

test("acceptance by yes and by a picked option gives the same consequence", async (t) => {
  for (const words of ["Yes.", "[picked] Gas"]) {
    const { start, apply, call, idOf } = await memory(t);
    await start(single);
    await apply(single, words, "Use gas in the kiln?");
    const list = await call();
    replaced(list);
    assert.ok(!list.includes(single));
    const history = await call(await idOf(result));
    for (const text of [words, "Use gas in the kiln?", single])
      assert.ok(history.includes(text), history);
  }
});

test("limits exclude talk, questions, leanings, a near miss and another project", async (t) => {
  const { start, apply, say, call, asked } = await memory(t, {
    [READERS.checker]: "no",
    [READERS.third]: "no",
  });
  await start(single);
  const unchanged = async () => {
    const list = await call();
    assert.ok(
      list.includes(old) &&
        list.includes(single) &&
        !list.includes("> " + result) &&
        !list.includes("ASK FIRST"),
      list,
    );
  };
  for (const text of ["We discussed gas.", "Could we use gas?"]) {
    await say(text, []);
    await unchanged();
  }
  await apply(single, "Maybe gas.", undefined, "studio", "leaning");
  await unchanged();
  await apply(single, "Switch to gas.", undefined, "annex");
  await unchanged();
  assert.equal(asked.filter((one) => one.what === "check").length, 0);
  await apply(
    single,
    "Use gas only in the heater.",
    undefined,
    "studio",
    "standing",
    "The heater uses gas.",
  );
  await unchanged();
  assert.equal(asked.filter((one) => one.what === "check").length, 2);
});

test("dependency asks about only the tied choice and says why", async (t) => {
  const { say, call, asked } = await memory(t);
  await say(order);
  await say(keep);
  await say(depends, [{ rule: { kind: "depends", target: order } }]);
  await say(change, [{ questions: [{ rule: depends, to: order }] }]);
  const list = await call();
  const caution = list.split("\n").filter((line) => line.includes("ASK FIRST"));
  assert.equal(caution.length, 1, list);
  assert.ok(caution[0]?.includes(order) && caution[0].includes(change), list);
  assert.ok(list.includes(keep));
  assert.equal(asked.find((one) => one.what === "check")?.input.claims[0].rule.says, depends);
  await say("Cancel that switch.", [{ lasts: "once", does: [["ends", change]] }]);
  assert.ok(!(await call()).includes("ASK FIRST"));
});

test("withdrawal of the trigger restores the value and the single rule", async (t) => {
  for (const retract of [true, false]) {
    const { start, apply, call, record, idOf, say } = await memory(t);
    await start(single);
    await apply(single);
    replaced(await call());
    if (retract)
      await record.add({
        kind: "retraction",
        id: "back",
        item: await idOf(change),
        saidAt: day(4),
        text: "",
      });
    else await say("Take back the switch.", [{ lasts: "once", does: [["ends", change]] }]);
    const list = await call();
    assert.ok(
      list.includes(old) &&
        list.includes(single) &&
        !list.includes("> " + result) &&
        !list.includes("> " + change),
      list,
    );
  }
});

test("checking the whole claim sends only disagreements to the third reader", async (t) => {
  for (const [first, last] of [
    ["yes", "no"],
    ["no", "yes"],
    ["no", "no"],
    ["unclear", "unclear"],
  ] as const) {
    const { start, apply, asked, call } = await memory(t, {
      [READERS.checker]: first,
      [READERS.third]: last,
    });
    await start(single);
    asked.length = 0;
    await apply(single);
    assert.deepEqual(
      asked.map((one) => one.what),
      first === "yes" ? ["find", "write", "check"] : ["find", "write", "check", "check"],
    );
    const checks = asked.filter((one) => one.what === "check");
    assert.deepEqual(
      checks.map((one) => one.model),
      first === "yes" ? [READERS.checker] : [READERS.checker, READERS.third],
    );
    for (const { input, model } of checks) {
      assert.equal(input.claims.length, model === READERS.checker ? 5 : 1);
      const [claim] = input.claims;
      assert.deepEqual(
        [claim.rule.words, claim.change.says, claim.new.says],
        [single, change, result],
      );
      assert.deepEqual(
        claim.removes.map((one: { says: string }) => one.says),
        [old, single],
      );
    }
    const list = await call();
    if (first === "yes" || last === "yes") replaced(list);
    else {
      assert.ok(list.includes(old) && list.includes(single) && !list.includes("> " + result), list);
      assert.equal(list.includes("ASK FIRST"), last === "unclear");
    }
  }
});

test("replacement follows the current target and a second rule in the same reading", async (t) => {
  const { say, start, call, asked } = await memory(t);
  await start();
  const newer = "The vent stays half open.";
  const other = "Whenever the vent stays open, the fan runs slowly.";
  const fan = "The fan runs slowly.";
  await say(newer, [{ does: [["replaces", old]] }]);
  await say(other, [{ rule: { kind: "recurring", target: null } }]);
  await say(change, [
    {},
    { sentence: result, follows: { rule, change } },
    { sentence: fan, follows: { rule: other, change: result } },
  ]);
  const list = await call();
  replaced(list);
  assert.ok(list.includes("> " + fan) && !list.includes("> " + newer), list);
  const claims = asked.findLast((one) => one.what === "check")?.input.claims;
  assert.equal(claims[0].removes[0].says, newer);
  assert.equal(claims[1].change.says, result);
});

test("replacement finds a choice made after an unlinked rule", async (t) => {
  const { say, apply, call, asked } = await memory(t);
  await say(single, [{ rule: { kind: "single", target: null } }]);
  await say(old);
  for (let n = 1; n <= 6; n++) await say(`Shelf ${n} is pine.`);
  await apply(single);
  replaced(await call());
  const claims = asked.findLast((one) => one.what === "check")?.input.claims;
  assert.deepEqual(
    claims[0].removes.map((one: { says: string }) => one.says),
    [old, single],
  );
});

test("lifetime allows two checked results of the same single use", async (t) => {
  const { say, call } = await memory(t);
  const fast = "The fan runs fast.";
  const slow = "The fan runs slowly.";
  const both = "On the first switch to gas the vent stays open and the fan runs slowly.";
  await say(old);
  await say(fast);
  await say(both, [{ rule: { kind: "single", target: old } }]);
  await say(change, [
    {},
    { sentence: result, follows: { rule: both, change }, does: [["replaces", old]] },
    { sentence: slow, follows: { rule: both, change }, does: [["replaces", fast]] },
  ]);
  const list = await call();
  replaced(list);
  assert.ok(list.includes("> " + slow) && !list.includes(fast) && !list.includes(both), list);
  await say("Cancel that switch.", [{ lasts: "once", does: [["ends", change]] }]);
  const restored = await call();
  for (const text of [old, fast, both]) assert.ok(restored.includes("> " + text), restored);
  for (const text of [result, slow]) assert.ok(!restored.includes("> " + text), restored);
});

test("sibling results find separate choices and never share a default target", async (t) => {
  const { say, call, asked } = await memory(t);
  const fast = "The fan runs fast.";
  const slow = "The fan runs slowly.";
  const light = "The lamp stays on.";
  const both = "On switching to gas the vent opens, the fan slows and the lamp stays on.";
  await say(fast);
  await say(old);
  await say(both, [{ rule: { kind: "single", target: old } }]);
  for (let n = 1; n <= 8; n++) await say(`Shelf ${n} is pine.`);
  await say(change, [
    {},
    { sentence: result, follows: { rule: both, change }, does: [["replaces", old]] },
    { sentence: slow, follows: { rule: both, change }, does: [["replaces", fast]] },
    { sentence: light, follows: { rule: both, change } },
  ]);
  const claims = asked.findLast((one) => one.what === "check")?.input.claims;
  assert.deepEqual(
    claims
      .slice(0, 3)
      .map((claim: { removes: { says: string }[] }) => claim.removes.map(({ says }) => says)),
    [[old, both], [fast, both], [both]],
  );
  const list = await call();
  replaced(list);
  assert.ok(
    list.includes("> " + slow) && list.includes("> " + light) && !list.includes(fast),
    list,
  );
});

test("an everywhere rule adds at most five choices to the message matches", async (t) => {
  const { say, asked } = await memory(t);
  for (let n = 1; n <= 15; n++) await say(`Shelf ${n} is pine.`, [{}], undefined, `shed${n}`);
  await say(rule, [{ applies: ["everywhere"], rule: { kind: "recurring", target: null } }]);
  await say("Use blue paper.", [{}], undefined, "office");
  const earlier = asked.findLast((one) => one.what === "write")?.input.earlier;
  assert.ok(earlier.some((one: { decision: string }) => one.decision === rule));
  assert.equal(earlier.length, 10);
});

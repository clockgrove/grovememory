import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { dream, type Step } from "../src/dream.ts";
import { kindOf, stopsAll } from "../src/failure.ts";
import { Meter } from "../src/meter.ts";
import { openModels } from "../src/models.ts";
import { recordOf } from "./helpers/record.ts";

const keys = { AI_GATEWAY_API_KEY: "one", OPENROUTER_API_KEY: "two" };
const refused = (status: number) =>
  Response.json({ error: { message: "private reply", type: "x" } }, { status });

async function round(count: number, ask: typeof fetch, spent = false) {
  const meter = new Meter();
  const models = meter.counted(await openModels(keys, ask));
  if (spent) meter.stop("spent");
  const step: Step = {
    name: "decisions",
    of: "messages",
    models: ["a/b"],
    waiting: () => 0,
    async run(progress) {
      await Promise.all(
        Array.from({ length: count }, async (_, n) => {
          const id = String(n);
          if (!progress.may(id)) return;
          try {
            await models.choose("a/b", {
              text: id,
              question: "Which?",
              choices: { red: "Red", blue: "Blue" },
            });
            progress.did++;
          } catch (error) {
            if (stopsAll(error)) throw error;
            progress.fail(id, kindOf(error));
          }
        }),
      );
    },
  };
  const { report, error } = await dream(
    [
      step,
      {
        ...step,
        name: "events",
        run: async (progress) => {
          progress.did++;
        },
      },
    ],
    await recordOf(),
    meter,
  );
  assert.equal(error, undefined);
  assert.equal(report.stopped, spent ? "spent" : undefined);
  assert.equal(report.steps[1]?.did, spent ? 0 : 1);
  return report.steps[0];
}

test("refused services are asked once each, even when the other service needs a retry", async () => {
  for (const second of [422, 403]) {
    let firstCalls = 0;
    let secondCalls = 0;
    const step = await round(1, (async (url: unknown) => {
      const other = String(url).includes("openrouter.ai");
      if (other) secondCalls++;
      else firstCalls++;
      return refused(other ? second : 400);
    }) as typeof fetch);
    assert.deepEqual([firstCalls, secondCalls], [1, second === 422 ? 1 : 3]);
    assert.deepEqual(step?.failed, second === 422 ? { RequestRefused: 1 } : { NoUsableAnswer: 1 });
  }
});

test("opening ten refusals stop even concurrent work, but one other answer lets the rest run", async () => {
  for (const success of [false, true]) {
    let calls = 0;
    let answered = false;
    const step = await round(25, (async (url: unknown) => {
      calls++;
      if (String(url).includes("openrouter.ai")) {
        if (success && !answered) {
          answered = true;
          return Response.json({
            id: "1",
            model: "m",
            answers: { it: { type: "choice", choice: "red", probabilities: { red: 1, blue: 0 } } },
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, cost: 0 },
          });
        }
        return refused(422);
      }
      return refused(400);
    }) as typeof fetch);
    assert.equal(calls, success ? 50 : 20);
    assert.equal(step?.models[0]?.calls, success ? 25 : 10);
    assert.equal(step?.did, success ? 1 : 0);
    assert.deepEqual(step?.failed, success ? { RequestRefused: 24 } : { StepRefused: 1 });
  }
});

test("ordinary failures still retry a lost connection and a busy service, and a spent limit stops calls", async (t) => {
  let tries = 0;
  const step = await round(1, (async () => {
    tries++;
    return refused(403);
  }) as typeof fetch);
  assert.equal(tries, 6);
  assert.deepEqual(step?.failed, { NoUsableAnswer: 1 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const meter = new Meter();
  let calls = 0;
  const models = meter.counted(
    await openModels({ OPENROUTER_API_KEY: "two" }, (async () => {
      if (++calls === 1)
        throw new TypeError("fetch failed", { cause: new Error("connection lost") });
      if (calls === 2) return refused(429);
      return Response.json({
        id: "1",
        model: "m",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { role: "assistant", content: '{"colour":"red"}' },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 },
      });
    }) as typeof fetch),
  );
  const ask = async () =>
    models.answer("a/b", {
      instructions: "Pick",
      prompt: "paint",
      schema: z.object({ colour: z.string() }),
    });
  const answer = ask();
  for (let step = 0; calls < 3 && step < 100; step++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(await answer, { colour: "red" });
  meter.stop("spent");
  await assert.rejects(ask(), /spent/);
  assert.equal(calls, 3);
});

test("ordinary failures across twelve questions never pause a step", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const status of [undefined, 429, 503]) {
    let calls = 0;
    const step = round(12, (async () => {
      calls++;
      if (!status) throw new TypeError("fetch failed", { cause: new Error("connection lost") });
      return refused(status);
    }) as typeof fetch);
    let done = false;
    void step.then(
      () => {
        done = true;
      },
      () => {
        done = true;
      },
    );
    for (let tick = 0; !done && tick < 100; tick++) {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(1000);
    }
    const result = await step;
    assert.deepEqual(result?.failed, { NoUsableAnswer: 12 });
    assert.equal(result?.models[0]?.calls, 36);
    assert.equal(calls, 36 * 2 * 3);
  }
});

test("ordinary failures stop the whole round at a spent limit", async () => {
  let calls = 0;
  const step = await round(
    12,
    (async () => {
      calls++;
      return refused(400);
    }) as typeof fetch,
    true,
  );
  assert.equal(calls, 0);
  assert.deepEqual(step?.failed, {});
});

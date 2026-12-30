import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { SetupError } from "../src/failure.ts";
import { openModels } from "../src/models.ts";

const keys = { AI_GATEWAY_API_KEY: "one", OPENROUTER_API_KEY: "two" };
const colours = { red: "It is red.", green: "It is green." };
const schema = z.object({ colour: z.string() });

/** The Vercel AI Gateway turns every call down, and OpenRouter answers with `reply`. */
function services(reply: unknown) {
  const asked: { host: string; body: Record<string, unknown> }[] = [];
  const answer = async (url: unknown, init?: RequestInit) => {
    const { host } = new URL(String(url));
    asked.push({ host, body: JSON.parse(String(init?.body)) });
    return host === "openrouter.ai"
      ? Response.json(reply)
      : Response.json({ error: { message: "secret plum", type: "x" } }, { status: 403 });
  };
  const costs: [string, number][] = [];
  const spent = (...cost: [string, number]) => costs.push(cost);
  return { asked, costs, models: openModels(keys, answer as typeof fetch, spent) };
}
const chat = (content: string) => ({
  id: "1",
  model: "m",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.5 },
});
const decision = (choice: string, probabilities?: object) => ({
  id: "1",
  model: "m",
  answers: { it: { type: "choice", choice, probabilities } },
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, cost: 0.25 },
});
const prompt = { instructions: "Which colour?", prompt: "secret plum", schema };
const question = { text: "secret plum", question: "Which colour?", choices: colours };

test("the second service answers when the first fails, and both are asked to keep nothing", async () => {
  const general = services(chat('{"colour":"green"}'));
  assert.deepEqual(await (await general.models).answer("a/b", prompt), { colour: "green" });
  const [vercel, openrouter] = general.asked;
  assert.equal(vercel?.host, "ai-gateway.vercel.sh");
  assert.match(JSON.stringify(vercel?.body), /"zeroDataRetention":true/);
  assert.partialDeepStrictEqual(openrouter?.body, { model: "a/b", provider: { zdr: true } });

  const decider = services(decision("green", { red: 0.1, green: 0.9 }));
  const picked = await (await decider.models).choose("a/b", question);
  assert.deepEqual(picked, { choice: "green", confidence: 0.9 });
  assert.partialDeepStrictEqual(decider.asked[1]?.body, { provider: { zdr: true } });
  assert.deepEqual([general.costs, decider.costs], [[["a/b", 0.5]], [["a/b", 0.25]]]);
});

test("a general model thinks a little, or not at all when asked so", async () => {
  const some = services(chat('{"colour":"green"}'));
  await (await some.models).answer("a/b", prompt);
  const none = services(chat('{"colour":"green"}'));
  await (await none.models).answer("a/b", { ...prompt, effort: "none" });
  assert.partialDeepStrictEqual(some.asked[0]?.body, { reasoning: "low" });
  assert.partialDeepStrictEqual(none.asked[0]?.body, { reasoning: "none" });
});

test("several questions about one text are one call, and are answered in their order", async () => {
  const answers = {
    n2: { type: "choice", choice: "red" },
    n1: { type: "choice", choice: "green" },
  };
  const { models, asked, costs } = services({ ...decision("green"), answers });
  const ask = { rules: "Be fair.", text: "secret plum", choices: colours };
  const picked = await (await models).chooseEach("a/b", { ...ask, questions: ["One?", "Two?"] });
  assert.deepEqual(picked, ["green", "red"]);
  assert.deepEqual([asked.length, costs], [2, [["a/b", 0.25]]]);
  const incomplete = services({ ...decision("green"), answers });
  const { chooseEach } = await incomplete.models;
  await assert.rejects(chooseEach("a/b", { ...ask, questions: ["One?", "Two?", "Three?"] }));
  assert.deepEqual(incomplete.costs, [["a/b", 0.25]]);
});

test("an answer of the wrong shape throws, and the error quotes nothing", async () => {
  const fails = async (reply: unknown, ask: "answer" | "choose") => {
    const models = await services(reply).models;
    const call = ask === "answer" ? models.answer("a/b", prompt) : models.choose("a/b", question);
    await assert.rejects(call, (error: Error) => {
      assert.match(
        error.message,
        /^a\/b gave no usable answer \(Vercel.*403; OpenRouter: \w+\)\.$/,
      );
      assert.doesNotMatch(JSON.stringify([error.message, error.stack, error.cause]), /plum/);
      return true;
    });
  };
  await fails(chat('{"color":"plum"}'), "answer");
  await fails(chat("plum"), "answer");
  await fails(decision("plum", { plum: 1 }), "choose");
  await fails(decision("green"), "choose");
});

test("an answer that cannot be used was charged all the same", async () => {
  const { models, costs } = services(chat("plum"));
  await assert.rejects((await models).answer("a/b", prompt));
  assert.deepEqual(costs, [["a/b", 0.5]]);
});

test("a refusal of every key or account is a failure of the setup, and one of them is not", async () => {
  const failing = (first: number, second: number) =>
    openModels(keys, (async (url: unknown) => {
      const status = String(url).includes("openrouter.ai") ? second : first;
      return Response.json({ error: { message: "secret plum", type: "x" } }, { status });
    }) as typeof fetch);
  const failure = async (first: number, second: number) => {
    const models = await failing(first, second);
    return models.choose("a/b", question).catch((error: Error) => error);
  };
  assert.ok((await failure(401, 402)) instanceof SetupError);
  const general = (await failing(401, 402)).answer("a/b", prompt);
  await assert.rejects(general, SetupError);
  assert.equal(((await failure(400, 401)) as Error).name, "NoUsableAnswer");
});

test("a call that hangs is made again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const late = new AbortController();
    setTimeout(() => late.abort(new DOMException("late", "TimeoutError")), ms);
    return late.signal;
  });
  for (const reply of [chat('{"colour":"green"}'), decision("green", { red: 0, green: 1 })]) {
    let calls = 0;
    const hangs = (_: unknown, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        if (++calls > 1) return resolve(Response.json(reply));
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const models = await openModels({ OPENROUTER_API_KEY: "two" }, hangs as typeof fetch);
    let done = false;
    const call = "choices" in reply ? models.answer("a/b", prompt) : models.choose("a/b", question);
    const ended = call.finally(() => {
      done = true;
    });
    for (let step = 0; !done && step < 1000; step++) {
      await new Promise((next) => setImmediate(next));
      t.mock.timers.tick(1000);
    }
    await ended;
    assert.equal(calls, 2);
  }
});

test("a key can come from a file that only its owner can read", async (t) => {
  await assert.rejects(openModels({}), SetupError);
  const folder = await mkdtemp(join(tmpdir(), "models-"));
  t.after(() => rm(folder, { recursive: true }));
  const env = { GROVEMEMORY_CONFIG_DIR: folder };
  await writeFile(join(folder, "openrouter-key"), "two\n", { mode: 0o600 });
  await openModels(env);
  await chmod(join(folder, "openrouter-key"), 0o644);
  await assert.rejects(openModels(env), /chmod 600 openrouter-key/);
});

test("all model requests explain pasted text and picked options", async () => {
  const text = "[pasted] blue\n[picked] green";
  const general = services(chat('{"colour":"green"}'));
  await (await general.models).answer("a/b", { ...prompt, prompt: text });
  const single = services(decision("green", { green: 1, red: 0 }));
  await (await single.models).choose("a/b", { ...question, text });
  const several = services({
    ...decision("green"),
    answers: { n1: { type: "choice", choice: "green" } },
  });
  await (await several.models).chooseEach("a/b", {
    rules: "Read this.",
    text,
    questions: ["One?"],
    choices: colours,
  });
  for (const service of [general, single, several]) {
    assert.equal(service.asked.length, 2);
    for (const { body } of service.asked) {
      const request = JSON.stringify(body);
      assert.ok(request.includes(JSON.stringify(text).slice(1, -1)));
      assert.match(request, /pasted text, not the person's own words/);
      assert.match(request, /\[picked\] are options the person selected/);
    }
  }
});

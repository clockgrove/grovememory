import type { TestContext } from "node:test";

interface Passage {
  index: number;
  kind: "quote" | "prose";
  text: string;
}

/** Script the provider response only. The export still uses openModels and the SDK. */
export function provider(answer: (passages: Passage[]) => unknown = unchanged) {
  return async (_url: unknown, init?: RequestInit) => {
    const { messages } = JSON.parse(String(init?.body));
    const prompt = messages.at(-1).content;
    const passages = JSON.parse(typeof prompt === "string" ? prompt : prompt[0].text);
    const content = JSON.stringify(answer(passages));
    return Response.json({
      id: "1",
      model: "m",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  };
}

export const unchanged = (passages: Passage[]) => ({
  reviews: passages.map(({ index }) => ({ index, parts: [] })),
});

export function offline(t: TestContext, answer?: Parameters<typeof provider>[0]) {
  t.mock.method(globalThis, "fetch", provider(answer));
  const env = process.env;
  process.env = {
    ...env,
    AI_GATEWAY_API_KEY: "",
    GROVEMEMORY_CONFIG_DIR: "",
    OPENROUTER_API_KEY: "test",
  };
  t.after(() => {
    process.env = env;
  });
}

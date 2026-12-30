/**
 * Calls hosted models: a general one for an answer of a given shape, and a decision model for one
 * choice out of a few. The Vercel AI Gateway serves them, and OpenRouter when that fails.
 *
 * A call throws unless it got an answer of the right shape. The error names the service and what went
 * wrong, and never quotes the text that was sent or the answer. It is a `SetupError` when no service
 * takes its key or has credit left.
 */
import "./network.ts";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { experimental_decide, generateText } from "ai";
import { questions } from "./questions.ts";
import { z } from "zod";
import { kindOf, RequestRefused, SetupError, statusOf } from "./failure.ts";

/** Applies equally to the reader, judges and models reviewing the record for names. */
const provenance =
  "Lines marked [pasted] are pasted text, not the person's own words. Lines marked [picked] are options the person selected, not words they typed.";

export interface Models {
  /** What a general model, such as `openai/gpt-6-luna`, answers. It thinks a little unless `effort` is `none`. */
  answer<T>(
    model: string,
    ask: { instructions: string; prompt: string; schema: z.ZodType<T>; effort?: "none" | "low" },
  ): Promise<T>;
  /** Which of the choices a decision model, such as `google/gemini-decision-2`, picks. */
  choose<Choice extends string>(
    model: string,
    ask: { text: string; question: string; choices: Record<Choice, string> },
  ): Promise<{ choice: Choice; confidence: number }>;
  /** What it picks for each of several questions about one text, in their order. `rules` is said once. */
  chooseEach<Choice extends string>(
    model: string,
    ask: { rules: string; text: string; questions: string[]; choices: Record<Choice, string> },
  ): Promise<Choice[]>;
}

type Decider = Exclude<Parameters<typeof experimental_decide>[0]["model"], string>;
type Options = NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;

interface Service {
  name: string;
  general(model: string): Parameters<typeof generateText>[0]["model"];
  decision(model: string): Decider;
  /** Asks for hosts that keep nothing of what is sent. */
  providerOptions: Options;
}

/** For each try. Up to three are made before the next service is asked. */
const TIMEOUT = 60_000;

/**
 * The SDK tries again after a busy service or a lost connection, but takes a timeout for a wish to
 * stop. So a call that got no answer in time is reported to it as a lost connection.
 */
const inTime =
  (fetch: typeof globalThis.fetch): typeof globalThis.fetch =>
  async (url, init) => {
    const late = AbortSignal.timeout(TIMEOUT);
    const signal = init?.signal ? AbortSignal.any([init.signal, late]) : late;
    try {
      const response = await fetch(url, { ...init, signal });
      return new Response(await response.arrayBuffer(), response);
    } catch (error) {
      if (late.aborted) throw new TypeError("fetch failed", { cause: late.reason });
      throw error;
    }
  };

/**
 * Uses each service that has a key: in AI_GATEWAY_API_KEY and OPENROUTER_API_KEY, or in the files
 * `ai-gateway-key` and `openrouter-key` of the folder GROVEMEMORY_CONFIG_DIR names.
 * `spent` hears what each call cost, where the service says.
 */
export async function openModels(
  env: NodeJS.ProcessEnv = process.env,
  ask = globalThis.fetch,
  spent: (model: string, usd: number) => void = () => {},
): Promise<Models> {
  const fetch = inTime(ask);
  const folder = env.GROVEMEMORY_CONFIG_DIR;
  const keyOf = async (name: string, file: string) =>
    env[name] || (folder && (await readSecret(folder, file)));
  const vercel = await keyOf("AI_GATEWAY_API_KEY", "ai-gateway-key");
  const openrouter = await keyOf("OPENROUTER_API_KEY", "openrouter-key");

  // The hook also opens local records and briefs. Only hosted calls need the SDKs.
  const { createGateway, experimental_decide, generateText, Output } = await import("ai");
  const services: Service[] = [];
  if (vercel) {
    const gateway = createGateway({ apiKey: vercel, fetch });
    services.push({
      name: "Vercel AI Gateway",
      general: (model) => gateway(model),
      decision: (model) => gateway.decisionModel(model),
      providerOptions: { gateway: { zeroDataRetention: true } },
    });
  }
  if (openrouter) {
    const { createOpenRouter } = await import("@openrouter/ai-sdk-provider");
    const decisionsBaseURL = "https://openrouter.ai/api/v1";
    const router = createOpenRouter({ apiKey: openrouter, decisionsBaseURL, fetch });
    services.push({
      name: "OpenRouter",
      general: (model) => router(model),
      // Its type is older than the SDK's: it takes no files, and only text is sent.
      decision: (model) => router.evaluationModel(model) as unknown as Decider,
      providerOptions: { openrouter: { provider: { zdr: true, data_collection: "deny" } } },
    });
  }
  if (!services.length)
    throw new SetupError(
      "No key for the hosted models. Set AI_GATEWAY_API_KEY or OPENROUTER_API_KEY, or write one to ai-gateway-key or openrouter-key in GROVEMEMORY_CONFIG_DIR.",
    );

  const first = async <T>(
    model: string,
    request: () => unknown,
    ask: (service: Service) => Promise<T>,
  ): Promise<T> => {
    const failures: string[] = [];
    const refusals = new Set<number>();
    let refused = true;
    let malformed = true;
    const step = questions.getStore();
    for (const service of services) {
      const key = () => step?.key(service.name, model, request()) ?? "";
      const prior = step?.refused.size && step.refused.get(key());
      if (prior) {
        failures.push(`${service.name}: status ${prior}`);
        refused = false;
        continue;
      }
      try {
        return await ask(service);
      } catch (error) {
        const status = statusOf(error);
        if (status === 400 || status === 422) step?.refused.set(key(), status);
        else malformed = false;
        if (status === 401 || status === 402) refusals.add(status);
        else refused = false;
        failures.push(`${service.name}: ${kindOf(error)}`);
      }
    }
    const why = `${model} gave no usable answer (${failures.join("; ")}).`;
    if (malformed) throw new RequestRefused(why);
    const error = refused
      ? new SetupError(`${why} Check the keys and the credit.`)
      : Object.assign(new Error(why), { name: "NoUsableAnswer" });
    if (refusals.size === 2) error.name = "KeyAndCreditRefused";
    else if (refusals.size) Object.assign(error, { statusCode: [...refusals][0] });
    throw error;
  };

  // The SDK can reject a paid reply (including a refusal) before experimental_decide returns.
  function metered(model: string, decider: Decider): Extract<Decider, { doDecide: unknown }> {
    const { specificationVersion, provider, modelId, supportedQuestionTypes } = decider;
    return {
      specificationVersion,
      provider,
      modelId,
      supportedQuestionTypes,
      async doDecide(options) {
        const result = await ("doDecide" in decider
          ? decider.doDecide(options)
          : decider.doEvaluate(options));
        spent(model, costOf(result.providerMetadata));
        return result;
      },
    };
  }

  return {
    answer: (model, { instructions, prompt, schema, effort = "low" }) =>
      first(
        model,
        () => ({
          instructions,
          prompt,
          schema: z.toJSONSchema(schema, { unrepresentable: "any" }),
          effort,
        }),
        async ({ general, providerOptions }) => {
          const { output } = await generateText({
            model: general(model),
            instructions: `${instructions}\n${provenance}`,
            prompt,
            output: Output.object({ schema }),
            reasoning: effort,
            providerOptions,
            // Before the answer is read: one of the wrong shape is charged too.
            onStepEnd: ({ providerMetadata }) => spent(model, costOf(providerMetadata)),
          });
          return output;
        },
      ),

    choose: <Choice extends string>(
      model: string,
      ask: { text: string; question: string; choices: Record<Choice, string> },
    ) =>
      first(
        model,
        () => ask,
        async ({ decision, providerOptions }) => {
          const { answers } = await experimental_decide({
            model: metered(model, decision(model)),
            state: ask.text,
            questions: {
              it: {
                type: "choice",
                instructions: `${ask.question}\n${provenance}`,
                criteria: ask.choices,
              },
            },
            providerOptions,
          });
          const { choice, probabilities } = answers.it;
          return {
            choice,
            confidence: z.number().min(0).max(1).parse(probabilities?.[choice]),
          };
        },
      ),

    chooseEach: <Choice extends string>(
      model: string,
      ask: { rules: string; text: string; questions: string[]; choices: Record<Choice, string> },
    ) =>
      first(
        model,
        () => ask,
        async ({ decision, providerOptions }) => {
          const { answers } = await experimental_decide({
            model: metered(model, decision(model)),
            state: [
              { type: "text", text: `${ask.rules}\n${provenance}` },
              { type: "text", text: ask.text },
            ],
            questions: Object.fromEntries(
              ask.questions.map((instructions, n) => [
                `n${n + 1}`,
                { type: "choice" as const, instructions, criteria: ask.choices },
              ]),
            ),
            providerOptions,
          });
          return ask.questions.map((_, n) => {
            const answer = answers[`n${n + 1}`];
            if (!answer) throw new Error("A question has no answer.");
            return answer.choice as Choice;
          });
        },
      ),
  };
}

/** In dollars. Zero when the service does not say. */
function costOf(metadata: unknown): number {
  const { gateway, openrouter } = (metadata ?? {}) as {
    gateway?: { cost?: unknown };
    openrouter?: { usage?: { cost?: unknown } };
  };
  return Number(gateway?.cost ?? openrouter?.usage?.cost ?? 0);
}

/** A key from a file that only its owner may read. Undefined when there is no such file. */
export async function readSecret(folder: string, name: string): Promise<string | undefined> {
  const path = join(folder, name);
  try {
    if (process.platform !== "win32" && (await stat(path)).mode & 0o077)
      throw new SetupError(
        `Others can read the file ${name}. Allow its owner only: chmod 600 ${name}`,
      );
    return (await readFile(path, "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

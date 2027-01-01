/**
 * LongMemEval-S for the tools over past sessions, for a plain search, and for the whole history with
 * no tool, which takes the 100 questions of sample.json. docs/benchmark.md has the whole run. Each step goes on from what is on disk, under evals/results/longmemeval.
 *
 * run.ts fill | answer <mini|sonnet|plain|whole> | judge <run> | score <run> [other run]
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { scanHistory } from "../../src/history-store.ts";
import { past } from "../../src/past.ts";
import { type PastName, pastHelp, pastInputs } from "../../src/past-tools.ts";

interface Case {
  question_id: string;
  question_type: string;
  question: string;
  answer: string | number;
  question_date: string;
  haystack_dates: string[];
  haystack_sessions: { role: "user" | "assistant"; content: string }[][];
}
interface Answer {
  answer: string;
  text: string;
  tokens: number;
  seconds: number;
}
/** The paper's judge three times, then the benchmark's own. */
type Verdicts = number[];
interface Message {
  role: string;
  content: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

const root = resolve(import.meta.dirname, "../results/longmemeval");
const at = (...path: string[]) => join(root, ...path);
const read = <T>(file: string, otherwise?: T): T =>
  otherwise !== undefined && !existsSync(file) ? otherwise : JSON.parse(readFileSync(file, "utf8"));
const save = (file: string, value: unknown) => {
  writeFileSync(`${file}.new`, JSON.stringify(value));
  renameSync(`${file}.new`, file);
};
const text = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8").trimEnd();
const cases = read<Case[]>(at("longmemeval_s_cleaned.json"));
const asked = (run: string): number[] =>
  run === "whole" ? JSON.parse(text("sample.json")) : [...cases.keys()];

async function each<T>(list: T[], atOnce: number, work: (item: T) => Promise<void>) {
  const left = list.values();
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (const item of left) await work(item);
    }),
  );
}

// A store for each question, filled from logs in Claude Code's form.
const home = (n: number) => at("stores", String(n));
const settings = (n: number) => ({
  GROVEMEMORY_CONFIG_DIR: join(home(n), "settings"),
  GROVEMEMORY_DIR: join(home(n), "record"),
  GROVEMEMORY_TIME_ZONE: "UTC",
  HOME: home(n),
  PATH: process.env.PATH,
});
/** The benchmark's ids tell which sessions hold the answer, so none of them is passed on. */
function idOf(value: string) {
  const h = createHash("sha256").update(`lme${value}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
function startOf(date: string) {
  const [, year, month, day, hour, minute] = /^(\d{4})\/(\d\d)\/(\d\d) \(\w+\) (\d\d):(\d\d)$/
    .exec(date)!
    .map(Number);
  return Date.UTC(year!, month! - 1, day, hour, minute);
}

async function fill(n: number) {
  if (existsSync(join(home(n), "filled"))) return;
  await rm(home(n), { recursive: true, force: true });
  const logs = join(home(n), "projects/chats");
  await mkdir(logs, { recursive: true });
  await mkdir(join(home(n), "settings"), { mode: 0o700 });
  await writeFile(join(home(n), "settings/feeder.json"), JSON.stringify({ searchOnly: true }));
  const { haystack_sessions, haystack_dates } = cases[n]!;
  for (const [s, turns] of haystack_sessions.entries()) {
    const sessionId = idOf(`${n} ${s}`);
    const rows = turns.map(({ role, content }, k) => ({
      uuid: idOf(`${n} ${s} ${k}`),
      timestamp: new Date(startOf(haystack_dates[s]!) + k * 60_000).toISOString(),
      sessionId,
      cwd: "/chats",
      entrypoint: "cli",
      type: role,
      ...(role === "user"
        ? { origin: { kind: "human" }, message: { role, content } }
        : { message: { role, content: [{ type: "text", text: content }] } }),
    }));
    const log = rows.map((row) => `${JSON.stringify(row)}\n`).join("");
    await writeFile(join(logs, `${sessionId}.jsonl`), log);
  }
  await scanHistory({
    roots: [dirname(logs)],
    settings: join(home(n), "settings"),
    record: join(home(n), "record"),
    decisionsSince: false,
    readers: 1,
  });
  await rm(dirname(logs), { recursive: true });
  await writeFile(join(home(n), "filled"), "");
}

/** The tool's answer, without the two lines that say that no background service runs. */
async function call(n: number, name: string, input: unknown) {
  const checked = pastInputs[name as PastName]?.safeParse(input);
  if (!checked) return "No such tool.";
  if (!checked.success) {
    const { path, message } = checked.error.issues[0]!;
    return `Invalid argument ${path.join(".")}. ${message}`;
  }
  try {
    const { content } = await past(name as PastName, checked.data, settings(n));
    const service = /^The history service is not running|^Session history is still being filled/;
    return content[0]!.text
      .split("\n")
      .filter((line) => !service.test(line))
      .join("\n");
  } catch (error) {
    return `Error: ${(error as Error).message}`;
  }
}

const NOT_KNOWN = "If something was never mentioned, say that the information is not available.";
const WITH_TOOLS = `You are the user's personal assistant. You can't see your past conversations with the user here, but you can look them up with the tools past_find, past_grep, past_read and past_typed. In their results, "person" is the user and "agent" is you, the assistant. Search goes by words: if a search doesn't bring what you need, search again with other words the user may have used, and read around a promising entry with past_read. When the answer depends on several mentions, or on the latest one, look for all of them before you answer. ${NOT_KNOWN}`;
const WITH_ALL = `You are the user's personal assistant. All your past conversations with the user are given with the question. In them, "assistant" is you. ${NOT_KNOWN}`;
const WITH_PASSAGES = `You are the user's personal assistant. Passages from your past conversations with the user, found by a search for the question, are given with it. In them, "assistant" is you. ${NOT_KNOWN}`;
const LOOK_UP =
  "They are not shown here. Look them up with your tools first, as often as you need.";

/** Every session by date, laid out as in the benchmark's own prompt for the whole history. */
function wholeHistory({ haystack_sessions, haystack_dates }: Case) {
  const sessions = haystack_sessions
    .map((turns, n) => ({ turns, date: haystack_dates[n]! }))
    .sort((a, b) => startOf(a.date) - startOf(b.date))
    .map(({ turns, date }, n) => {
      const said = turns.map(({ role, content }) => `${role}: ${content.trim()}`).join("\n\n");
      return `### Session ${n + 1}:\nSession Date: ${date}\nSession Content:\n\n${said}\n`;
    });
  return `\n\n${sessions.join("\n")}\n`;
}

/** Without `steps`, the paper's prompt loses the form in which the model writes out its reasoning. */
function ask({ question, question_date }: Case, { steps, memories = LOOK_UP } = { steps: false }) {
  let prompt = text("answer.txt");
  if (!steps) {
    const cut = (from: string, to: string) => {
      prompt = prompt.slice(0, prompt.indexOf(from)) + prompt.slice(prompt.indexOf(to));
    };
    cut("You MUST follow a structured", "Actively look");
    cut("# RESPONSE FORMAT", "{context}");
    prompt = `${prompt.slice(0, prompt.indexOf("Now, follow the Chain"))}Give the concise answer with all specific details preserved.`;
  }
  const dated = `Question date: ${question_date}\nTreat this as the current time when resolving relative phrases such as "recently", "last month", "previous", "current", or "now". Only use memories dated at or before this question date.\nQuestion: ${question}`;
  return prompt
    .replace(
      "{context}",
      () => `The memories are your past conversations with the user. ${memories}`,
    )
    .replace("Question: {question}", () => dated);
}
function final(answer: string) {
  const from = answer.lastIndexOf("FINAL ANSWER:");
  return (from < 0 ? answer : answer.slice(from + 13).replace(/^\*\*(?=\s)/, "")).trim();
}

// Dollars for a million tokens: in, in from the cache, out.
const PRICE: Record<string, [number, number, number]> = {
  "openai/gpt-4.1-mini": [0.4, 0.1, 1.6],
  "openai/gpt-4o-mini": [0.15, 0.075, 0.6],
  "openai/gpt-4o": [2.5, 1.25, 10],
};
const most = Number(process.env.MOST ?? 2);
const spent = read<{ usd: number }>(at("spent.json"), { usd: 0 });

async function chat(model: string, body: Record<string, unknown>) {
  for (let tries = 1; ; tries++) {
    if (spent.usd > most) throw new Error(`MOST is reached: $${spent.usd.toFixed(2)}`);
    try {
      const response = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.AI_GATEWAY_API_KEY}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          providerOptions: { gateway: { only: ["openai"] } },
          ...body,
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      const { choices, usage } = (await response.json()) as {
        choices: { message: Message }[];
        usage: {
          prompt_tokens: number;
          completion_tokens: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };
      const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
      const [input, again, output] = PRICE[model]!;
      spent.usd +=
        ((usage.prompt_tokens - cached) * input +
          cached * again +
          usage.completion_tokens * output) /
        1e6;
      save(at("spent.json"), spent);
      return { message: choices[0]!.message, tokens: usage.prompt_tokens };
    } catch (error) {
      if (tries === 5) throw error;
      await new Promise((done) => setTimeout(done, 1500 * 2 ** tries));
    }
  }
}

async function withMini(n: number) {
  const tools = Object.entries(pastInputs).map(([name, shape]) => {
    const { $schema: _, ...parameters } = z.toJSONSchema(shape, { io: "input" });
    return {
      type: "function",
      function: { name, description: pastHelp[name as PastName][0], parameters },
    };
  });
  const messages: Message[] = [
    { role: "system", content: WITH_TOOLS },
    { role: "user", content: ask(cases[n]!, { steps: true }) },
  ];
  let read = 0;
  for (let round = 0; ; round++) {
    const { message, tokens } = await chat("openai/gpt-4.1-mini", {
      prompt_cache_key: `lme-${n}`,
      max_tokens: 8192,
      messages,
      tools,
      tool_choice: round < 15 ? "auto" : "none",
    });
    read += tokens;
    const calls = message.tool_calls ?? [];
    if (!calls.length || round === 15) return { text: message.content ?? "", tokens: read };
    messages.push({ role: "assistant", content: message.content ?? "", tool_calls: calls });
    for (const { id, function: used } of calls) {
      let input: unknown;
      try {
        input = JSON.parse(used.arguments || "{}");
      } catch {
        input = undefined;
      }
      const content =
        input === undefined ? "Arguments are not valid JSON." : await call(n, used.name, input);
      messages.push({ role: "tool", tool_call_id: id, content });
    }
  }
}

/** Claude Code with a settings folder's login, but none of its settings, tools or servers. */
function withSonnet(system: string, prompt: string, server?: string) {
  const {
    promise,
    resolve: answered,
    reject,
  } = Promise.withResolvers<{ text: string; tokens: number }>();
  const child = spawn(
    "claude",
    [
      ...["-p", "--model", "claude-sonnet-5-6", "--output-format", "json"],
      ...["--setting-sources", "", "--tools", "", "--no-session-persistence"],
      ...["--strict-mcp-config", "--mcp-config"],
      JSON.stringify({ mcpServers: server ? { past: { type: "http", url: server } } : {} }),
      ...(server ? ["--allowedTools", "mcp__past", "--max-turns", "25"] : ["--max-turns", "2"]),
      ...["--system-prompt", system],
    ],
    { cwd: at("empty"), timeout: 600_000, stdio: ["pipe", "pipe", "inherit"] },
  );
  let out = "";
  child.stdout.on("data", (part) => (out += part));
  child.on("error", reject);
  child.on("close", () => {
    try {
      const { result = "", is_error, subtype, usage } = JSON.parse(out);
      if (is_error && subtype !== "error_max_turns") throw new Error(result);
      const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens } = usage;
      const tokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens;
      answered({ text: result, tokens });
    } catch (error) {
      reject(error);
    }
  });
  child.stdin.end(prompt);
  return promise;
}

/** The four tools over MCP, at `/<question's number>`. */
async function serve() {
  const http = createServer(async (request, response) => {
    if (request.method !== "POST") return void response.writeHead(405).end();
    const n = Number(request.url!.slice(1));
    const server = new McpServer({ name: "past", version: "1" });
    for (const [name, inputSchema] of Object.entries(pastInputs))
      server.registerTool(
        name,
        { description: pastHelp[name as PastName][0], inputSchema },
        async (input: unknown) => ({
          content: [{ type: "text" as const, text: await call(n, name, input) }],
        }),
      );
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  await new Promise<void>((ready) => http.listen(0, "127.0.0.1", ready));
  const { port } = http.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, close: () => http.close() };
}

async function answer(run: string) {
  const file = at(`${run}.json`);
  const done = read<Record<string, Answer>>(file, {});
  await mkdir(at("empty"), { recursive: true });
  const server = run === "sonnet" ? await serve() : undefined;
  const passages = run === "plain" ? read<string[]>(at("passages.json")) : [];
  const one = (n: number) => {
    if (run === "mini") return withMini(n);
    if (server) return withSonnet(WITH_TOOLS, ask(cases[n]!), `${server.url}/${n}`);
    if (run === "whole")
      return withSonnet(
        WITH_ALL,
        ask(cases[n]!, { steps: false, memories: wholeHistory(cases[n]!) }),
      );
    const memories = `These passages were found for the question, the best match first:\n\n${passages[n]}\n`;
    return withSonnet(WITH_PASSAGES, ask(cases[n]!, { steps: false, memories }));
  };
  const left = asked(run).filter((n) => !done[n]);
  await each(left, Number(process.env.AT_ONCE ?? 6), async (n) => {
    const from = performance.now();
    try {
      const { text, tokens } = await one(n);
      const seconds = Math.round((performance.now() - from) / 100) / 10;
      done[n] = { answer: final(text), text, tokens, seconds };
      save(file, done);
    } catch (error) {
      console.log("failed", n, (error as Error).message.slice(0, 200));
    }
  });
  server?.close();
  console.log(
    Object.keys(done).length,
    "of",
    asked(run).length,
    "answered. Run it again for the rest.",
  );
}

async function judge(run: string) {
  const answers = read<Record<string, Answer>>(at(`${run}.json`));
  const file = at(`${run}-verdicts.json`);
  const done = read<Record<string, Verdicts>>(file, {});
  const prompts = read<Record<string, string>>(at(`${run}-prompts.json`)); // from judge.py
  const [system, ...user] = text("judge.txt").split("\n\n");
  const jobs = Object.keys(answers).flatMap((n) => [0, 1, 2, 3].map((turn) => [n, turn] as const));
  await each(
    jobs.filter(([n, turn]) => done[n]?.[turn] == null),
    16,
    async ([n, turn]) => {
      const verdicts = (done[n] ??= []);
      if (turn === 3) {
        const { message } = await chat("openai/gpt-4o", {
          max_tokens: 10,
          messages: [{ role: "user", content: prompts[n] }],
        });
        verdicts[3] = Number(/yes/i.test(message.content ?? ""));
        return;
      }
      const content = user
        .join("\n\n")
        .replace("{question}", () => cases[Number(n)]!.question)
        .replace("{golden_answer}", () => String(cases[Number(n)]!.answer))
        .replace("{generated_answer}", () => answers[n]!.answer);
      const { message } = await chat("openai/gpt-4o-mini", {
        max_tokens: 400,
        messages: [
          { role: "system", content: system },
          { role: "user", content },
        ],
      });
      verdicts[turn] = Number(/"label"\s*:\s*"correct"/i.test(message.content ?? ""));
    },
  ).finally(() => save(file, done));
}

/** The mean in percent, with a 95% interval from drawing the questions again 10,000 times. */
function interval(values: number[]) {
  const mean = (list: number[]) => (100 * list.reduce((a, b) => a + b, 0)) / list.length;
  const draw = () => mean(values.map(() => values[Math.floor(Math.random() * values.length)]!));
  const draws = Array.from({ length: 10_000 }, draw).sort((a, b) => a - b);
  return `${mean(values).toFixed(1)} (${draws[250]!.toFixed(1)} to ${draws[9749]!.toFixed(1)})`;
}

function score(run: string, other?: string) {
  const those = asked(run);
  const verdicts = (name: string) => {
    const all = read<Record<string, Verdicts>>(at(`${name}-verdicts.json`));
    return those.map((n) => all[n] ?? [0, 0, 0, 0]); // no answer counts as wrong
  };
  const judges = {
    "benchmark's judge": (v: Verdicts) => v[3]!,
    "paper's judge": (v: Verdicts) => (v[0]! + v[1]! + v[2]!) / 3,
  };
  const mine = verdicts(run);
  const kinds = [...new Set(those.map((n) => cases[n]!.question_type))];
  for (const [name, right] of Object.entries(judges)) {
    console.log(`${run}, ${name}: ${interval(mine.map(right))}`);
    for (const kind of kinds) {
      const some = mine.filter((_, k) => cases[those[k]!]!.question_type === kind);
      console.log(`  ${kind}: ${interval(some.map(right))}`);
    }
    if (other) {
      const theirs = verdicts(other);
      const lead = interval(mine.map((v, n) => right(v) - right(theirs[n]!)));
      console.log(`  lead over ${other}: ${lead}`);
    }
  }
}

const [step, run = "", other] = process.argv.slice(2);
if (step === "fill") await each([...cases.keys()], 4, fill);
else if (step === "answer") await answer(run);
else if (step === "judge") await judge(run);
else if (step === "score") score(run, other);
else
  console.log(
    "run.ts fill | answer <mini|sonnet|plain|whole> | judge <run> | score <run> [other run]",
  );

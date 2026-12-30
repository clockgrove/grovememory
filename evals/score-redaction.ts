/**
 * Scores redaction on the invented messages: `node evals/score-redaction.ts [finder] [runs]`. The known
 * formats need nothing. The names need a key, as src/models.ts says, and are left out without one.
 */
import { forEach } from "../src/workers.ts";
import { openModels } from "../src/models.ts";
import { nameFinder } from "../src/names.ts";
import type { Redactor } from "../src/redact.ts";
import { CHAT, found, HARD, plain } from "../test/helpers/private.ts";
import { testRedactor } from "../test/helpers/redactor.ts";

const [finder = "", runs = "1"] = process.argv.slice(2);
const uses = (text: string, word: string) =>
  text.match(new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(word)}(?![\\p{L}\\p{N}])`, "gu"))
    ?.length ?? 0;

/** Prints how many values of each type came out right, and which did not. */
async function score(messages: string[], redactor: Redactor, skip: string[] = []) {
  const count: Record<string, { right: number; of: number }> = {};
  const wrong: string[] = [];
  let failed = 0;
  const read = async (message: string) => {
    const [out = ""] = await redactor.redact([plain(message)]);
    const values = found(message);
    const stays = values.filter(({ type }) => type === "keep").map(({ value }) => value);
    for (const { type, value } of values) {
      if (skip.includes(type)) continue;
      // A word may stand elsewhere in the message as something to keep.
      const words = value.match(/[\p{L}\p{M}\p{N}]{2,}/gu) ?? [value];
      const left = words.some((word) => uses(out, word) > uses(stays.join(" "), word));
      const right = type === "keep" ? out.includes(value) : !left;
      count[type] ??= { right: 0, of: 0 };
      count[type].of++;
      if (right) count[type].right++;
      else wrong.push(`${type}: ${value.slice(0, 40)}`);
    }
  };
  await forEach(messages, 8, async (message) => {
    await read(message).catch(() => failed++);
  });
  console.log({ count, wrong: wrong.sort(), failed });
}

await score(CHAT, testRedactor(), ["name", "address"]);
if (process.env.AI_GATEWAY_API_KEY || process.env.OPENROUTER_API_KEY) {
  let cost = 0;
  const models = await openModels(process.env, fetch, (_, usd) => {
    cost += usd;
  });
  const names = nameFinder(models, { GROVEMEMORY_NAME_FINDER: finder });
  const all = Array.from({ length: Number(runs) }, () => HARD).flat();
  await score(all, testRedactor({ finder: names }));
  console.log(`$${cost.toFixed(4)}`);
}

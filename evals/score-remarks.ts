/**
 * `node evals/score-remarks.ts [--practice]` reads each message of `evals/remarks.ts` three times by
 * itself, and prints how often it was kept as something that lasts, only as an order or a leaning, or
 * not at all, and what that cost. It asks the models. With `--practice` it leaves out what is for the
 * check alone.
 */
import { parseArgs } from "node:util";
import type { Item } from "../src/items.ts";
import { Meter } from "../src/meter.ts";
import { openModels } from "../src/models.ts";
import { decide, find } from "../src/read-message.ts";
import { type Remark, REMARKS } from "./remarks.ts";
import { entriesOf } from "../src/threads.ts";
import { forEach } from "../src/workers.ts";

const { values } = parseArgs({ options: { practice: { type: "boolean" } } });
const meter = new Meter();
const models = meter.counted(await openModels(process.env, fetch, meter.spent));

const said = (
  hour: number,
  answering: string,
  text: string,
): Extract<Item, { kind: "message" }> => ({
  ...{ id: `m${hour}`, kind: "message", session: "s1", project: "house", title: "House", text },
  ...{ saidAt: new Date(Date.UTC(2031, 3, 2, hour)).toISOString(), answering },
  receivedAt: "2031-04-03T00:00:00.000Z",
});

const rows = new Map<string, { of: number; other: number; lasting: number; nothing: number }>();
const read = async ({ kind, isCheck, ...one }: Remark) => {
  const message = said(9, one.answering, one.text);
  const next = said(10, one.reply, one.next);
  const { holds, about } = await find(models, message, next);
  const decisions = holds
    ? await decide(models, {
        ...{ messages: [{ message, about }], thread: entriesOf([message, next]), day: [] },
        ...{ earlier: async () => [], projects: new Set(["house"]), formerly: new Map() },
      })
    : new Map();
  const kept: { lasts: string }[] = decisions.get(message.id) ?? [];
  const name = `${kind}${isCheck ? ", for the check alone" : ""}`;
  const row = rows.get(name) ?? { of: 0, other: 0, lasting: 0, nothing: 0 };
  rows.set(name, row);
  row.of++;
  if (!kept.length) row.nothing++;
  else if (kept.some(({ lasts }) => lasts === "standing" || lasts === "until")) row.lasting++;
  else row.other++;
};
const cases = REMARKS.filter(({ isCheck }) => !values.practice || !isCheck);
await forEach([...cases, ...cases, ...cases], 8, read);
console.table(Object.fromEntries([...rows].sort()));
console.log(`$${meter.total.toFixed(3)}`);

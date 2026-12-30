/**
 * `node evals/score-brief.ts <project>...` makes the brief of each project, with the settings of
 * `openBriefs()`, and prints what it took and how long it is. It prints numbers only.
 */
import { heldEntries } from "../src/answers.ts";
import { toText } from "../src/answer-text.ts";
import { openBriefs } from "../src/brief.ts";
import { projectName } from "../src/items.ts";
import { openModels } from "../src/models.ts";
import { openRecord } from "../src/open.ts";

const cost = new Map<string, number>();
const briefs = openBriefs(process.env, () =>
  openModels(process.env, fetch, (model, usd) => {
    cost.set(model, (cost.get(model) ?? 0) + usd);
  }),
);
if (!briefs) throw new Error("Set GROVEMEMORY_BRIEF_DIR to the folder for the briefs.");
const items = await openRecord().items({ requireComplete: true });
const characters = (entries: Parameters<typeof toText>[0][]) =>
  entries.reduce((sum, entry) => sum + toText(entry).length, 0);

for (const project of process.argv.slice(2).map(projectName)) {
  cost.clear();
  const start = performance.now();
  const { entries, work, failed } = await briefs.of(items, project);
  const seconds = (performance.now() - start) / 1000;
  const held = heldEntries(items, { project }).entries;
  console.table({
    decisions: held.length,
    ...work,
    "lines by a model": entries.filter((e) => e.type === "brief" && e.wordsOf === "a brief").length,
    "given as they are": entries.filter((e) => e.type === "brief" && e.wordsOf !== "a brief")
      .length,
    "given whole": entries.filter(({ type }) => type === "decision").length,
    characters: characters(entries),
    "characters of what_holds": characters(held),
    seconds: seconds.toFixed(1),
    ...Object.fromEntries([...cost].map(([model, usd]) => [`$ ${model}`, usd.toFixed(5)])),
  });
  if (failed !== undefined) console.log(`Not all could be asked: ${failed}`);
}

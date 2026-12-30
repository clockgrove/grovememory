/**
 * A day in a few lines of plain text, for a phone: the numbers of its summary, what failed, how many
 * decisions wait for the owner's tap, and where the page is. It has numbers, kinds of failure and the
 * steps' names, and never a message, a decision, a session or a project.
 */
import { dayIn, daysBefore } from "./days.ts";
import { createPageData, type PageStore } from "./page-data.ts";

const HEALTH = { running: "", behind: "Behind", silent: "Not syncing", empty: "No data" };

const per100 = (count: number, of: number) => ((count / of) * 100).toFixed(1);

/**
 * Without a day it is yesterday, by the zone of the summaries: that day is whole, and what models
 * judge of a day is judged once it is over. What waits and whether it runs is as of now.
 */
export async function digestOf(store: PageStore, page: string, asked?: string): Promise<string> {
  const { at, timeZone, on, health, review } = await createPageData(store).decisions();
  const day = asked ?? daysBefore(dayIn(timeZone, at), 1);
  const [[daily], before] = await Promise.all([store.days(day, day), store.before?.()]);
  const lines = [`GroveMemory, ${day}`];
  if (daily?.v === 2) {
    const { repeated, toldAfterOver, ignored, othersWork, used, health } = daily;
    const was = before ? `, before ${per100(before.repeated.count, before.typed)}` : "";
    const rate = ` (${per100(repeated.count, repeated.of)} per 100${was})`;
    const numbers = [
      ["Repeated decisions", repeated, `messages${rate}`],
      [
        toldAfterOver.cases.some((one) => one.never)
          ? "Expired or never decided"
          : "Expired, still told",
        toldAfterOver,
        "told",
      ],
      ["Reminders ignored", ignored, "judged"],
      ["Wrong session", othersWork, "judged"],
      ["Reminders used", used, "given"],
    ] as const;
    for (const [name, { count, of }, what] of numbers)
      if (of > 0) lines.push(`${name}: ${count} of ${of} ${what}`);
    const { reading, judging } = health.cost;
    if (reading !== undefined && judging !== undefined && (reading || judging))
      lines.push(`Reading $${reading.toFixed(2)}, judging $${judging.toFixed(2)}`);
    for (const { where, why, count } of health.failures)
      lines.push(`Failed: ${where}, ${why}, ${count} times`);
    if (health.refused.length) lines.push(`Not taken in: ${health.refused.length}`);
  } else lines.push("No summary of this day");
  if (!on) lines.push("Now off");
  else if (health.state !== "running") {
    const last = health.last ? `, last seen ${dayIn(timeZone, health.last)}` : "";
    lines.push(`Now: ${HEALTH[health.state]}${last}`);
  }
  return [...lines, `To review: ${review.length}`, page, ""].join("\n");
}

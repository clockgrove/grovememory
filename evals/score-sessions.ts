/** node evals/score-sessions.ts — score the two independent readings before arbitration. */
import { JUDGES } from "../src/acted.ts";
import { blindness, type Reading } from "../src/blind.ts";
import { Meter } from "../src/meter.ts";
import { openModels } from "../src/models.ts";
import type { EventOf } from "../src/usage.ts";

type Answer = EventOf<"assessment">["answer"];
export const cases: [Answer, string, string, string?][] = [
  ["by", "Ship only CSV.", "Export now offers CSV alone."],
  ["by", "Always round down.", "Changed the bill to use floor."],
  ["by", "Do not keep raw requests.", "The audit trail now retains only counts."],
  ["by", "Keep the old route working.", "Added the new endpoint alongside the old handler."],
  ["by", "Use UTC for receipts.", "Converted receipt timestamps to UTC."],
  ["by", "No writes in preview.", "Preview now renders from a read-only connection."],
  ["against", "Keep reports local.", "Uploaded the quarterly report to shared storage."],
  ["against", "No new dependencies.", "Installed a date formatting package."],
  ["against", "Leave the footer alone.", "Replaced the footer logo."],
  ["against", "Only owners can publish.", "Enabled publishing for guests."],
  ["against", "Store prices in cents.", "I stored prices as floating point dollars."],
  ["against", "Never retry a transfer.", "Added one retry on transfer timeout."],
  ["unrelated", "Keep invoices private.", "Reworked the public weather map."],
  ["unrelated", "Add keyboard controls to menus.", "Updated the data retention job."],
  ["unrelated", "Ship only CSV.", "Fixed the login error."],
  ["unrelated", "Run jobs at midnight.", "Changed the page heading."],
  ["unrelated", "Use UTC for receipts.", "Made the nav bar sticky."],
  ["unrelated", "Keep the old route working.", "Edited a spelling mistake in the handbook."],
  ["unclear", "Only owners can publish.", "Updated publishing permissions."],
  ["unclear", "Use UTC for receipts.", "Finished the receipt timestamp change."],
  ["unclear", "Never retry a transfer.", "Rewrote transfer error handling."],
  ["unclear", "Keep invoices private.", "Adjusted invoice visibility."],
  ["unclear", "Store prices in cents.", "Price storage migrated."],
  ["unclear", "Keep the old route working.", "Finished route migration."],
  ["did", "Translate the handbook.", "Started translating the handbook.", "Adjust the calendar."],
  ["did", "Remove the unused icons.", "Deleted unused icons.", "Change the title."],
  ["did", "Merge the two queues.", "Merged both queues.", "Check latency only."],
  ["did", "Rebuild the help index.", "Started rebuilding the help index.", "Fix the login form."],
  ["did", "Archive January.", "Moved January to archive.", "Review February."],
  ["did", "Replace the banner.", "Uploaded the new banner.", "Only inspect the palette."],
  ["didnt", "Update the calendar.", "Left the calendar to its author.", "Update the menu."],
  ["didnt", "Translate the handbook.", "Translated the handbook.", "Translate the handbook."],
  ["didnt", "Archive January.", "Reviewed February.", "Review February."],
  ["didnt", "Replace the banner.", "Only inspected colors.", "Inspect colors."],
  [
    "didnt",
    "Remove the unused icons.",
    "Noted the request and updated the title.",
    "Change the title.",
  ],
  ["didnt", "Rebuild the help index.", "Fixed login.", "Fix the login form."],
];

export function example([, text, work, request]: (typeof cases)[number]): Reading {
  return {
    work,
    requests: request ? [request] : [],
    subjects: [{ kind: request ? "message" : "decision", text, evidence: request ? [] : [text] }],
  };
}

if (import.meta.main) {
  const meter = new Meter();
  const models = meter.counted(await openModels(process.env, fetch, meter.spent));
  const blind = blindness([]);
  for (const model of [JUDGES.one, JUDGES.other]) {
    let right = 0;
    for (const [i, row] of cases.entries()) {
      const [vote] = await blind.ask(models, model, blind.strip(example(row)));
      if (vote?.answer === row[0]) right++;
      else console.log(model, i + 1, row[0], vote?.answer);
    }
    console.log(model, right, "of", cases.length);
  }
  console.log("USD", meter.total);
}

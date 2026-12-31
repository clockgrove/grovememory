/**
 * Erases one message or note for good, with all that was read from it:
 * `GROVEMEMORY_DIR=<folder> node src/erase.ts <id>`. The id of a decision stands for the message it was
 * read from.
 *
 * With GROVEMEMORY_INDEX_DIR and GROVEMEMORY_BRIEF_DIR it also leaves the search index and the briefs
 * there. The feeder has the server erase it. After a stop, run it again: what is left in the record the
 * feeder does by itself.
 */
import { access } from "node:fs/promises";
import { eraseHistory } from "./erase-history.ts";
import { forgetIds } from "./history-store.ts";
import { decisionId } from "./answers.ts";
import { eraseLines } from "./brief.ts";
import type { Item } from "./items.ts";
import { isDecision } from "./owner.ts";
import { openUsage } from "./open-usage.ts";
import { eraseWords } from "./search-words.ts";
import type { Storage } from "./storage.ts";
import { openRecord } from "./open.ts";
import { madeFrom, type MemoryRecord } from "./record.ts";
import { type LocalSearch, openSearch } from "./search.ts";

export interface Erased {
  /** How many items went, in this run. */
  items: number;
  /** Decisions that stay and may say some of it in other words: they changed one that went, or it them. */
  near: string[];
  /** Whether every copy in the search index is gone. */
  isIndexClear: boolean;
}

/** The message or note that an id stands for. */
function wholeOf(items: readonly Item[], given: string): string {
  const byId = new Map(items.map((item) => [item.id, item]));
  const item = byId.get(given) ?? byId.get(decisionId(items, given));
  if (item?.kind === "decision") return item.message;
  if (item?.kind === "addition" || item?.kind === "message" || item?.kind === "note")
    return item.id;
  throw new Error(
    item
      ? `That is a ${item.kind}. Give a message or a note.`
      : "Nothing in the record has this id.",
  );
}

/** What else on this computer can hold words of the record, apart from its search index. */
export interface Copies {
  usage?: Storage | undefined;
  /** The folder of the briefs. */
  briefs?: string | undefined;
  /** Record folder beside which this machine keeps session history. */
  history?: string;
}

/** Erases the items with these very ids and all that was made from them. Gives every id that went. */
export async function eraseItems(
  record: MemoryRecord,
  given: readonly string[],
  { usage, briefs, history }: Copies,
): Promise<ReadonlySet<string>> {
  const known = [...given, ...(await record.erased())];
  const gone = madeFrom(await record.items(), known);
  const ids = new Set([...known, ...gone.map((item) => item.id)]);
  // The record last, since what it still has says what is to go from the others.
  if (history) forgetIds(history, ids);
  if (usage) await eraseWords(usage);
  if (briefs) await eraseLines(briefs, ids);
  await record.erase(given);
  return ids;
}

export async function erase(
  record: MemoryRecord,
  given: string,
  { search, ...copies }: Copies & { search?: LocalSearch | undefined } = {},
): Promise<Erased> {
  const items = await record.items();
  const known = await record.erased();
  const skipped = record.skipped(given);
  const id = known.includes(given) || skipped ? given : wholeOf(items, given);
  const ids = await eraseItems(record, [id], copies);
  const gone = items.filter((item) => ids.has(item.id));
  // The index after the record, as any later search puts it right too.
  const isIndexClear = search ? await search.erase(await record.items()) : true;

  const changed = (some: readonly Item[]) =>
    some.flatMap((item) => (item.kind === "decision" ? item.does.map(({ to }) => to) : []));
  const before = new Set(changed(gone));
  const near = items.filter(
    (item) =>
      isDecision(item) &&
      !ids.has(item.id) &&
      (before.has(item.id) || changed([item]).some((to) => ids.has(to))),
  );
  return {
    items: gone.length + (skipped ? 1 : 0),
    near: near.map((item) => item.id),
    isIndexClear,
  };
}

if (import.meta.main) {
  const { GROVEMEMORY_INDEX_DIR: index, GROVEMEMORY_BRIEF_DIR: briefs } = process.env;
  let search: LocalSearch | undefined;
  try {
    const [id, ...more] = process.argv.slice(2);
    if (id === "--history") {
      eraseHistory(more);
      process.exit(0);
    }
    if (!id || more.length) throw new Error("Give the id of one message or note.");
    const isThere =
      index &&
      (await access(index).then(
        () => true,
        () => false,
      ));
    if (isThere) search = await openSearch();
    const usage = openUsage("feeder")?.storage;
    const { items, near, isIndexClear } = await erase(openRecord(), id, {
      briefs,
      history: process.env.GROVEMEMORY_DIR,
      search,
      usage,
    });
    console.log(
      `Erased here for good: ${items} items. Their ids stay, so that nothing brings them back.`,
    );
    if (near.length)
      console.log(
        `These decisions stay, and may say some of it in other words: ${near.join(", ")}`,
      );
    if (!index || !briefs || !usage)
      console.log(
        `Not looked at, as it is not set: ${[!index && "GROVEMEMORY_INDEX_DIR", !briefs && "GROVEMEMORY_BRIEF_DIR", !usage && "GROVEMEMORY_USAGE_DIR"].filter(Boolean).join(", ")}. If you use it, run this again with it.`,
      );
    if (!isIndexClear)
      console.log("The search index has a copy left. Run this again in some minutes.");
    console.log(`On the server, the feeder has it erased as soon as it reaches it. The search index there is clear some 5 minutes later.
What can still be restored:
- For 30 days, the server's database as it was, by someone who can deploy to your Cloudflare account.
- The agent's own logs, and what other sessions were told, for as long as the agent keeps them. Nothing is taken from there again.
- Your own backups of these folders, for as long as you keep them.`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    await search?.close();
  }
}

/**
 * What the search index holds for each item of the record, for the index in this process and the one
 * that the server runs. The index only finds. It is a copy of the record's text, so it can be built
 * again at any time. How a hit stands is worked out from the items when it is returned, so a new
 * decision or retraction of one needs no indexing.
 */
import { scriptMessages } from "./readings.ts";
import { createHash } from "node:crypto";
import { type Index, type IndexHit, type PutDocument } from "@clockgrove/groveindex/client";
import type { Decision, Item, Message, Note } from "./items.ts";
import { type Standing, standings } from "./view.ts";

/** The fields of ours in the index. */
export const FIELDS = {
  kind: "string",
  saidAt: "string",
  session: "string",
  digest: "string",
} as const;

/** The text models installed by GroveIndex here and on the server. */
export const SEARCH_MODEL = "bekko-embedding-v1-a25m/ms-marco-minilm-l-6-v2";

export interface Hit {
  /** Raw text similarity, or the keyword score outside the vector candidates. */
  score?: number;
  keywordOnly?: boolean;
  /** What was found, with its text, its times and, for a reply, what it was answering. */
  item: Message | Decision | Note;
  /** The message a decision was read from, or the found message itself. Absent for a note. */
  message?: Message;
  /**
   * The decision's standing, or that of each one read from the message. A note has none: it is a
   * session's own words and holds nothing.
   */
  standings: Standing[];
}

/** The digest of each text in the index, by id: an item redacted again has another text. */
export async function indexedTexts(index: Pick<Index, "list">) {
  const texts = new Map<string, unknown>();
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page = await index.list({ offset, limit: 1000 });
    for (const { id, fields } of page.documents) texts.set(id, fields?.digest);
    offset = page.nextOffset;
  }
  return texts;
}

/** Every message, and every decision and note that counts, as the hit it would be. */
export function hitsFrom(items: readonly Item[]): Map<string, Hit> {
  const scripts = scriptMessages(items);
  const hits = new Map<string, Hit>();
  for (const item of items) {
    if (item.kind === "message" && !scripts.has(item.id))
      hits.set(item.id, { item, message: item, standings: [] });
    if (item.kind === "note") hits.set(item.id, { item, standings: [] });
  }
  for (const item of items)
    if (item.kind === "retraction" && hits.get(item.item)?.item.kind === "note")
      hits.delete(item.item);
  for (const standing of standings(items).values()) {
    const { decision } = standing;
    const of = hits.get(decision.message);
    of?.standings.push(standing);
    hits.set(decision.id, { item: decision, message: standing.message, standings: [standing] });
  }
  return hits;
}

export const digest = (text = "") => createHash("sha256").update(text).digest("hex");

export function textOf({ item }: Hit) {
  if (item.kind === "decision") return `${item.text}\n\n${item.words}`;
  const answering = item.kind === "message" ? item.answering : undefined;
  return [item.text, answering].filter((part) => part).join("\n\n");
}

/** Plain text, not Markdown, which would drop what looks like frontmatter. */
export const toDocument = (hit: Hit, text: string): PutDocument => ({
  ...{ id: hit.item.id, fields: fieldsOf(hit, text), mediaType: "text/plain" },
  bytes: Buffer.from(text).toString("base64"),
});

/**
 * The same text as Markdown that says it to the letter: every sign that could mean something has a
 * backslash. A control character would have the document refused, and all that is sent with it.
 * A GroveIndex server reads plain text in a Linux sandbox alone, and Markdown also where none can start.
 */
export const toMarkdownDocument = (hit: Hit, text: string): PutDocument => ({
  ...{ id: hit.item.id, fields: fieldsOf(hit, text) },
  markdown: text.replace(/[^\P{Cc}\s]/gu, " ").replace(/[!-/:-@[-`{-~]/g, "\\$&"),
});

function fieldsOf({ item, message }: Hit, text: string) {
  const session = item.kind === "note" ? item.session : message?.session;
  return {
    ...{ kind: item.kind, saidAt: item.saidAt, digest: digest(text) },
    ...(session !== undefined && { session }),
  };
}

/** The fused score rescales even a poor nearest match to the top of its query. */
export function scored(hit: Hit, { signals }: IndexHit): Hit {
  const text = signals.find((s) => s.signal === "words-text");
  if (text) return { ...hit, score: text.score };
  const keywords = signals.find((s) => s.signal === "words-fulltext");
  return keywords ? { ...hit, score: keywords.score, keywordOnly: true } : hit;
}

/** GroveIndex accepts up to 10,000 ids in a filter and returns up to 100 hits per page. */
const FILTERED = 10_000;
const MOST = 100;

/** The tool gives 20 places to ordinary hits, even when a one-time message wins. */
export async function searchHits(
  index: Pick<Index, "find">,
  words: string,
  kept: ReadonlyMap<string, Hit>,
  onceMessages: ReadonlySet<string> | undefined,
  scores: boolean | undefined,
  limit = 20,
) {
  const filtered = kept.size <= FILTERED;
  const query = {
    // GroveIndex finds only what holds each quoted phrase. A message quotes what need not be there.
    words: words.replace(/["“”„‟«»]/g, " "),
    limit: filtered && !onceMessages?.size ? limit : MOST,
    ...(filtered && { filter: [{ field: "id", op: "in" as const, value: [...kept.keys()] }] }),
  };
  const hits: Hit[] = [];
  let ordinary = 0;
  let cursor: string | undefined;
  do {
    const page = await index.find({ ...query, ...(cursor && { cursor }) });
    for (const match of page.hits) {
      const hit = kept.get(match.id);
      if (!hit) continue;
      if (onceMessages?.has(match.id)) {
        if (hits.length) continue;
      } else ordinary++;
      hits.push(scores ? scored(hit, match) : hit);
      if (ordinary === limit) return hits;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return hits;
}

/** The kinds of failure that are about what is in a document, and not about the index. */
const OF_A_TEXT = ["decode_failed", "invalid_input", "payload_too_large", "unsupported_media"];

/**
 * Saves the texts, and gives those that GroveIndex refuses. It saves all that it is given or none,
 * so each half is tried by itself until the one that it refuses stands alone.
 */
export async function putTexts<Document>(
  index: { put(documents: Document[]): Promise<unknown> },
  some: [string, Hit][],
  toDocument: (hit: Hit, text: string) => Document,
): Promise<[string, Hit][]> {
  if (!some.length) return [];
  try {
    await index.put(some.map(([, hit]) => toDocument(hit, textOf(hit))));
    return [];
  } catch (error) {
    const { GroveIndexError } = await import("@clockgrove/groveindex/client");
    if (!(error instanceof GroveIndexError && OF_A_TEXT.includes(error.code))) throw error;
    if (some.length === 1) {
      console.error(`The search index refuses a text: ${error.name} ${error.code}`);
      return some;
    }
    const half = Math.ceil(some.length / 2);
    return [
      ...(await putTexts(index, some.slice(0, half), toDocument)),
      ...(await putTexts(index, some.slice(half), toDocument)),
    ];
  }
}

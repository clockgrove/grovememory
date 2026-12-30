/**
 * Search on the server: GroveIndex's own server, which runs beside this Worker and has no address of
 * its own. The record is what counts. What the index lacks of it, or has too much, is put right one
 * step after another, each at an alarm, so nothing waits for the index and a stop loses nothing.
 */
import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { GroveIndexClient, GroveIndexError } from "@clockgrove/groveindex/client";
import { type GroveIndexBindings, groveIndex } from "@clockgrove/groveindex/cloudflare";
import { kindOf } from "./failure.ts";
import {
  digest,
  type Hit,
  hitsFrom,
  indexedTexts,
  searchHits,
  textOf,
  toMarkdownDocument,
} from "./hits.ts";
import { logged } from "./index-calls.ts";
import type { Item } from "./items.ts";
import type { Search } from "./mcp.ts";

/** What the Worker has for the index. The bindings are GroveIndex's own. */
export interface SearchEnv extends GroveIndexBindings {
  /** The key that `GROVEINDEX_CONFIG_JSON` has the entry of. */
  GROVEINDEX_API_KEY: string;
}

type Deployment = Awaited<ReturnType<ReturnType<typeof groveIndex>["deployment"]>>;
type Failed = Extract<Deployment, { state: "failed" }>;
/** What GroveIndex knows of the last deploy. */
export interface Deploy {
  id: string;
  tag: string;
  /** Whether the server that answers is the version of this deploy. An update that was given up leaves the old one. */
  isServing: boolean;
  /** When and why this deploy's update was given up. */
  failed?: Pick<Failed, "at" | "reason"> & { exitCode?: number };
}

/** GroveIndex saves so many documents before it answers. With one more it makes a job of them. */
const AT_ONCE = 63;
/** How often the record changed since the index had all of it. */
const BEHIND = "search/behind";
/** Since when each step has failed. */
const FAILING = "search/failing";
/** The texts that GroveIndex refuses. */
const REFUSED = "search/refused";
interface Refused {
  /** The deploy that they were refused in. Another one can have another GroveIndex. */
  deploy: string;
  /** Whether the index has taken any text since it was empty. */
  hasTaken: boolean;
  /** The digest of each, by id. */
  texts: Record<string, string>;
}

/** The kinds of failure that are about what is in a document, and not about the server. */
const OF_A_TEXT = ["decode_failed", "invalid_input", "payload_too_large", "unsupported_media"];
const isOfAText = (error: unknown) =>
  error instanceof GroveIndexError && OF_A_TEXT.includes(error.code);

/** What is said of a failure, which can name what was asked: only what kind it is. */
const reason = (error: unknown) =>
  error instanceof GroveIndexError ? `${error.name} ${error.code}` : kindOf(error);

export class ServerSearch implements Search {
  readonly #index: GroveIndexClient;
  readonly #env: SearchEnv;
  readonly #storage: DurableObjectStorage;
  readonly #deploy: string;
  /** The digest of each text in the index, by id, as far as it is known. */
  #indexed: Map<string, unknown> | undefined;

  constructor(env: SearchEnv, storage: DurableObjectStorage) {
    this.#storage = storage;
    this.#env = env;
    this.#deploy = env.GROVEINDEX_DEPLOY.id;
    this.#index = new GroveIndexClient({
      url: "https://groveindex.internal", // any name: the request stays in this Worker
      key: env.GROVEINDEX_API_KEY,
      fetch: logged(groveIndex(env).fetch as typeof fetch),
      retries: 0, // a request waits for a server that starts, and the next step is another try
    });
  }

  /** Whether the index may lack something of the record. */
  get isBehind() {
    return this.#storage.kv.get(BEHIND) !== undefined;
  }

  #refused(): Refused {
    const refused = this.#storage.kv.get<Refused>(REFUSED);
    if (refused?.deploy === this.#deploy) return refused;
    return { deploy: this.#deploy, hasTaken: false, texts: {} };
  }

  /** How many texts are not in the index because GroveIndex refuses them. */
  get refused() {
    return Object.keys(this.#refused().texts).length;
  }

  /** To be told before the record changes, so that a stop between the two is made up for. */
  async changed() {
    this.#storage.kv.put(BEHIND, (this.#storage.kv.get<number>(BEHIND) ?? 0) + 1);
    await this.#storage.setAlarm(Date.now());
  }

  /**
   * Brings the index one step nearer to the record, and has the next one made if there is more to do.
   * A step that fails is tried again after as long as it has been failing. `read` gives the items once
   * no change is under way.
   */
  async step(read: () => Promise<readonly Item[]>) {
    const { kv } = this.#storage;
    const from = Date.now();
    const seen = kv.get(BEHIND);
    try {
      const isDone = await this.#step(await read());
      kv.delete(FAILING);
      if (isDone && kv.get(BEHIND) === seen) kv.delete(BEHIND);
      else await this.#storage.setAlarm(Date.now());
    } catch (error) {
      console.error(`The search index: ${reason(error)}`);
      this.#indexed = undefined;
      const since = kv.get<number>(FAILING) ?? from;
      kv.put(FAILING, since);
      const now = Date.now();
      await this.#storage.setAlarm(now + (now - since));
    }
  }

  async #step(items: readonly Item[]): Promise<boolean> {
    const found = hitsFrom(items);
    const digests = new Map([...found].map(([id, hit]) => [id, digest(textOf(hit))]));
    const { documents } = await this.#index.status();
    if (this.#indexed?.size !== documents) this.#indexed = await indexedTexts(this.#index);
    const indexed = this.#indexed;

    // A text saved in another one's place would leave the old one in the index's files for up to a
    // day. What is removed is gone from them within minutes, so a replaced text is removed first.
    const old = [...indexed].filter(([id, was]) => digests.get(id) !== was).map(([id]) => id);
    if (old.length) await this.#index.remove(old);
    for (const id of old) indexed.delete(id);

    // One that was refused is tried again when its text changes, or when the index was lost.
    const refused = this.#refused();
    const isLost = documents === 0 && refused.hasTaken;
    refused.texts = Object.fromEntries(
      Object.entries(refused.texts).filter(([id, of]) => !isLost && digests.get(id) === of),
    );
    const missing = [...found].filter(([id]) => !indexed.has(id) && !(id in refused.texts));
    const some = missing.slice(0, AT_ONCE);
    for (const [id] of await this.#put(some)) refused.texts[id] = digests.get(id) ?? "";
    for (const [id] of some) if (!(id in refused.texts)) indexed.set(id, digests.get(id));
    refused.hasTaken = indexed.size > 0;
    this.#storage.kv.put(REFUSED, refused);
    return some.length === missing.length;
  }

  /**
   * Saves the texts, and gives those that GroveIndex refuses. It saves all that it is given or none,
   * so each half is tried by itself until the one that it refuses stands alone.
   */
  async #put(some: [string, Hit][]): Promise<[string, Hit][]> {
    if (!some.length) return [];
    try {
      await this.#index.put(some.map(([, hit]) => toMarkdownDocument(hit, textOf(hit))));
      return [];
    } catch (error) {
      if (!isOfAText(error)) throw error;
      if (some.length === 1) {
        console.error(`The search index refuses a text: ${reason(error)}`);
        return some;
      }
      const half = Math.ceil(some.length / 2);
      return [...(await this.#put(some.slice(0, half))), ...(await this.#put(some.slice(half)))];
    }
  }

  async search(
    items: readonly Item[],
    words: string,
    { keep, scores, onceMessages }: Parameters<Search["search"]>[2],
  ): Promise<Hit[]> {
    const found = hitsFrom(items);
    const kept = new Map([...found].filter(([id]) => keep(id) || onceMessages?.has(id)));
    if (!kept.size) return [];
    try {
      const [matches, { documents }] = await Promise.all([
        searchHits(this.#index, words, kept, onceMessages, scores),
        this.#index.status(),
      ]);
      // An index that was lost or made anew is filled again, and a step that waits is made now.
      const isWhole = documents + this.refused === found.size;
      if (this.isBehind || !isWhole) await this.changed();
      return matches;
    } catch (error) {
      if (error instanceof GroveIndexError && error.code === "invalid_input") throw error;
      console.error(`The search index: ${reason(error)}`);
      throw new Error(
        "Search is not there just now: its index is starting or down. This says nothing about what is on record. Read every page of what_holds instead.",
      );
    }
  }

  /**
   * What GroveIndex says of the server it runs, such as where that is, and whether it is the deployed
   * version. Fails when it is not there.
   */
  async state() {
    const index = groveIndex(this.#env);
    // First, as it begins an update, which `deployment` only reads.
    await index.scheduled();
    const now = await index.deployment();
    const deploy: Deploy = {
      id: now.deploy,
      tag: this.#env.GROVEINDEX_DEPLOY.tag,
      isServing: now.state === "serving",
    };
    if (now.state === "failed") {
      const { at, reason } = now;
      deploy.failed = { at, reason, ...(reason === "stopped" && { exitCode: now.exitCode }) };
    }
    const { server } = await this.#index.status();
    return { isBehind: this.isBehind, refused: this.refused, server, deploy };
  }
}

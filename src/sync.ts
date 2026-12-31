/**
 * Keeps the record here and the server's in step. The feeder runs it.
 *
 * Nothing is noted down of what was sent. The server says what it holds, and what differs is sent,
 * so a stop at any moment loses nothing. For an item that both have, the one here counts, since only
 * here is it read for names.
 */
import { byReceipt } from "./order.ts";
import { createHash } from "node:crypto";
import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connected, switches } from "./connect.ts";
import { eraseItems } from "./erase.ts";
import { SESSIONS, type Switch } from "./session-switches.ts";
import { SetupError } from "./failure.ts";
import { type ItemSummary, summaryOf } from "./item-summary.ts";
import { fromMarkdown, Id, knownKind, type Kind, SkippedItem, toMarkdown } from "./items.ts";
import { readSecret } from "./models.ts";
import { keptWords } from "./open.ts";
import type { MemoryRecord } from "./record.ts";
import type { LocalSearch } from "./search.ts";
import type { Storage } from "./storage.ts";
import { NetworkCode, type RequestKind } from "./usage.ts";

/** The server answered, and not with what was asked for. */
export class ServerError extends Error {
  override name = "ServerError";
  readonly statusCode: number;
  /** The id of the record that the answer is about, when the server says it. */
  readonly record: string | null;
  constructor({ status, headers }: Pick<Response, "status" | "headers">) {
    super("The server did not do it.");
    this.statusCode = status;
    this.record = headers.get("GroveMemory-Record");
  }
}

/** Fetch wraps the connection error. Node can report one failure per address. */
function networkCode(error: unknown): string | undefined {
  if (error instanceof AggregateError) return networkCode(error.errors[0]);
  if (!(error instanceof Error)) return;
  const code = NetworkCode.safeParse((error as NodeJS.ErrnoException).code);
  return code.success ? code.data : networkCode(error.cause);
}

export class NoAnswer extends Error {
  override name = "NoAnswer";
  readonly request: RequestKind;
  readonly code: string | undefined;

  constructor(path: string, method: string | undefined, cause: unknown) {
    super("The server did not answer.", { cause });
    const files = path.startsWith("/v1/files");
    const write = method === "PUT" || method === "DELETE";
    this.request = files ? (write ? "writeFile" : "readFiles") : write ? "writeItem" : "readItems";
    this.code = networkCode(cause);
  }
}

/** Both sides were in step, and are not any more. */
class Different extends Error {
  override name = "Different";
}

/** Asks the server. Throws for any answer that is not a 2xx. */
export type Ask = (path: string, init?: { method: string; body?: string }) => Promise<Response>;

export interface Server {
  ask(signal: AbortSignal): Promise<Ask>;
  /** Begins a connection on which the server says that something changed. */
  open(recordId?: string): Promise<WebSocket>;
}

/**
 * The server that GROVEMEMORY_SERVER names, with the key in GROVEMEMORY_SERVER_KEY or in the file
 * `server-key` of the settings' folder. Undefined without an address: nothing is sent anywhere then.
 */
export function openServer(
  settings: string,
  env: NodeJS.ProcessEnv = process.env,
  fetch = globalThis.fetch,
): Server | undefined {
  const address = env.GROVEMEMORY_SERVER;
  if (!address) return undefined;
  const connection = async () => {
    const url = URL.parse(address);
    const isHere = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url?.protocol !== "https:" && !(isHere && url.protocol === "http:"))
      throw new SetupError("GROVEMEMORY_SERVER is no https address.");
    const key = env.GROVEMEMORY_SERVER_KEY || (await readSecret(settings, "server-key"));
    if (!key) throw new SetupError("The server's key is missing: put it in the file server-key.");
    return { url, headers: { Authorization: `Bearer ${key}` } };
  };
  return {
    async ask(signal) {
      const { url, headers } = await connection();
      return async (path, init) => {
        let answer: Response;
        try {
          // A redirect would take what is sent to somewhere else.
          const readingItems =
            !init && (path.split("?")[0] === "/v1/items" || path.startsWith("/v1/items/"));
          answer = await fetch(new URL(path, url), {
            ...init,
            headers: readingItems ? { ...headers, "GroveMemory-Skipped": "1" } : headers,
            signal,
            redirect: "error",
          });
        } catch (cause) {
          throw new NoAnswer(path, init?.method, cause);
        }
        if (!answer.ok) throw new ServerError(answer);
        return answer;
      };
    },
    async open(recordId) {
      const { url, headers } = await connection();
      // Node's takes headers, which the type of the web's does not have.
      const options = {
        headers: { ...headers, ...(recordId && { "GroveMemory-Searches": recordId }) },
      };
      return new WebSocket(new URL("/v1/changes", url).href, options as object as string[]);
    },
  };
}

/** What sessions and the owner say to the server. All else is written here. */
const FROM_THE_SERVER: readonly Kind[] = [
  "addition",
  "correction",
  "note",
  "retraction",
  "wording",
];
/** The answers that would be the same for this item each time: any other may pass. */
const REFUSED = [400, 409, 410, 413, 422];
/** The server's answer for an item that was erased, by itself or with what it was made from. */
const ERASED = 410;
/** The server writes each of these once, under a name that this machine never uses. */
const SERVER_EVENTS = /^events\/\d{4}-\d\d-\d\d\/server-\d+\.ndjson$/;
const OFF = "control/off";
const KEEP = "control/keep.txt";
/** Events are kept by the UTC day and summaries by the owner's, and either can change after its end. */
const RECENT = 2 * 24 * 60 * 60 * 1000;

const isThere = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const setThere = (path: string, is: boolean) =>
  is ? writeFile(path, "", { flag: "a" }) : rm(path, { force: true });

/** As the bucket names a content. */
const etagOf = (text: string) => createHash("md5").update(text).digest("hex");

export interface Round {
  ask: Ask;
  bound?(id: string): void;
  record: MemoryRecord;
  /** Where the events and the summaries are. */
  usage?: Storage | undefined;
  briefs?: string | undefined;
  /** Record folder beside which this machine keeps session history. */
  history?: string;
  /** Opens the search index, which loses what is erased here. */
  search?: (() => Promise<LocalSearch>) | undefined;
  settings: string;
  mostUsd?: number;
  judgingLimit?: number;
  local?: Awaited<ReturnType<typeof switches>>;
  now: Date;
  /** Receive server changes in this round as well as sending local changes. */
  receive: boolean;
  /** With `receive`: at everything on both sides. The first round always does. */
  all: boolean;
  /** Is called when all from the server is here, to bring the summaries up to date. */
  note(): Promise<void>;
  /** Hears of each thing that failed while the rest went on. */
  fail(error: unknown): Promise<void>;
  stop: AbortSignal;
  /**
   * Whether to start another round before anything more is sent or read. What is left waits for the next round,
   * so that the switch need not wait for a first import.
   */
  isAsked(): boolean;
}

const RECORD_ID = "/v1/files/record-id";
export class AnotherComputer extends SetupError {
  constructor() {
    super(
      "The server belongs to another computer. Use that computer's record and settings folders with its feeder stopped, or use a separate server.",
    );
  }
}

async function checkRecord({ ask, record, bound }: Round, owner: string) {
  if (owner === "unclaimed") {
    const listing = (await (await ask("/v1/items")).json()) as
      | ItemSummary[]
      | { items: ItemSummary[] };
    const items = Array.isArray(listing) ? listing : listing.items;
    // GitHub day ids are the same on every computer watching that repository.
    const fed = items.filter(
      ({ kind }) => kind !== "events" && knownKind(kind) && !FROM_THE_SERVER.includes(kind),
    );
    if (fed.length) {
      const mine = new Set([
        ...(await record.items()).map(({ id }) => id),
        ...(await record.erased()),
      ]);
      if (!fed.some(({ id }) => mine.has(id) || record.skipped(id))) throw new AnotherComputer();
    }
    const id = await record.syncId(true);
    if (!id) throw new SetupError("Restore the record-id file from a backup.");
    owner = await (await ask(RECORD_ID, put(id))).text();
  }
  if (!owner || owner !== (await record.syncId())) throw new AnotherComputer();
  bound?.(owner);
}

export class Sync {
  #bound = false;
  /** What the server holds, by id. */
  #summaries: Map<string, ItemSummary> | undefined;
  #latest = new Date(0).toISOString();
  /** The hash of each item that the server refused, so that it is not sent again as it is. */
  readonly #refused = new Map<string, string>();

  #different = false;
  #legacy = true;
  readonly #skipped = new Set<string>();

  /** Incremental rounds skip full comparisons and unchanged refused items. */
  get unresolved() {
    return this.#different || this.#refused.size > 0 || this.#skipped.size > 0;
  }

  /**
   * Throws when the server cannot be reached. `isNew` when the record got something from it, and
   * `hasFailed` when something else is to be tried again.
   */
  async run(given: Round): Promise<{ isNew: boolean; hasFailed: boolean }> {
    const round = this.#summaries ? given : { ...given, receive: true, all: true };
    const { stop, note } = round;
    const got = { isNew: false, hasFailed: false };
    if (round.receive) {
      const there = await this.#files(round);
      await this.#compare(round, got);
      await this.#fetch(round, got);
      if (stop.aborted) return got;
      await this.#erase(round);
      await note();
      await this.#sendFiles(round, there);
    }
    if (!round.receive) {
      if (this.#bound) await checkRecord(round, await (await round.ask(RECORD_ID)).text());
      await this.#erase(round);
    }
    await this.#send(round, got);
    return got;
  }

  /** The switch, the words to keep and the server's events. Gives what the server has, by path. */
  async #files(round: Round): Promise<Map<string, string>> {
    const { ask, all, now, settings, usage, mostUsd, local } = round;
    const answer = await ask(`/v1/files${all ? "" : `?since=${recent(now)}`}`);
    const owner = answer.headers.get("GroveMemory-Record");
    if (owner !== null) {
      await checkRecord(round, owner);
      this.#bound = true;
    } else if (this.#bound) throw new SetupError("Update the Worker before syncing this record.");
    const there = new Map(Object.entries((await answer.json()) as Record<string, string>));

    // An older server does not publish this capability.
    if (answer.headers.has("GroveMemory-Sessions")) {
      const ids = (await connected(settings)).map((one) => one.session);
      const judgingLimit = answer.headers.has("GroveMemory-Judging")
        ? round.judgingLimit
        : undefined;
      if (
        judgingLimit !== undefined ||
        ids.length ||
        mostUsd !== undefined ||
        there.has("control/sessions.json")
      ) {
        const controls = local ?? (await switches(settings));
        const publish = async () => {
          const sessions = ids.map((id) => ({ id, applied: controls.applied(id) }));
          const response = await ask(SESSIONS, {
            method: "POST",
            body: JSON.stringify({ sessions, limit: mostUsd, judgingLimit }),
          });
          return (await response.json()) as Switch[];
        };
        const requested = await publish();
        if (
          await controls.apply(
            requested.filter((one) => ids.includes(one.id)),
            Date.now(),
          )
        )
          await publish();
      }
    }

    // What both had last says which side was switched since.
    const [off, last] = [join(settings, "off"), join(settings, "server-off")];
    const [here, before, isOff] = [await isThere(off), await isThere(last), there.has(OFF)];
    if (isOff !== before) await setThere(off, isOff);
    else if (here !== before) await ask(`/v1/files/${OFF}`, put(here ? "" : undefined));
    await setThere(last, isOff !== before ? isOff : here);

    // Before any item that has one of them.
    const words = (await keptWords(settings)).join("\n");
    if (there.get(KEEP) !== etagOf(words)) {
      await ask(`/v1/files/${KEEP}`, put(words));
      this.#refused.clear();
    }

    if (usage) {
      const mine = new Set(await usage.list("events"));
      for (const path of there.keys())
        if (SERVER_EVENTS.test(path) && !mine.has(path))
          await usage.create(path, await (await ask(`/v1/files/${path}`)).text());
    }
    return there;
  }

  /** Asks what the server holds: all of it, or what it received since the last time. */
  async #compare({ ask, record, fail, all }: Round, got: { hasFailed: boolean }) {
    const answer = await ask(`/v1/items${all ? "" : `?since=${this.#latest}`}`);
    // Older servers give just the array. Skips come in full even on incremental rounds.
    const listing = (await answer.json()) as
      | ItemSummary[]
      | { items: ItemSummary[]; skipped: Pick<SkippedItem, "id" | "why">[] };
    this.#legacy = Array.isArray(listing);
    const found = Array.isArray(listing) ? listing : listing.items;
    this.#skipped.clear();
    if (!Array.isArray(listing))
      for (const { id, why } of listing.skipped) {
        if (!Id.safeParse(id).success) continue;
        this.#skipped.add(id);
        this.#summaries?.delete(id);
        got.hasFailed = true;
        await fail(new SkippedItem(id, why === "newer" ? "newer" : "unreadable"));
      }
    this.#latest = found.at(-1)?.receivedAt ?? this.#latest;
    const before = this.#summaries;
    if (!all && before) {
      for (const one of found) before.set(one.id, one);
      return;
    }
    const summaries = new Map(found.map((one) => [one.id, one]));
    this.#summaries = summaries;
    this.#refused.clear();
    const erased = await record.erased();
    const mine = new Set([...(await record.items()).map(({ id }) => id), ...erased]);
    for (const id of erased) before?.delete(id);
    const isLost = before?.values().some(({ id, hash }) => summaries.get(id)?.hash !== hash);
    const isStrange = found.some(
      ({ id, kind }) =>
        !mine.has(id) && !record.skipped(id) && !FROM_THE_SERVER.includes(kind) && knownKind(kind),
    );
    this.#different = !!isLost || isStrange;
    if (this.#different) await fail(new Different("The server and the record differ."));
  }

  async #download(
    { ask, fail, stop }: Round,
    { id, kind }: ItemSummary,
    got: { hasFailed: boolean },
  ) {
    try {
      const parsed = fromMarkdown(await (await ask(`/v1/items/${id}`)).text());
      if (parsed.id !== id || parsed.kind !== kind) throw new Error("Item does not match listing.");
      return parsed;
    } catch (error) {
      if (stop.aborted) return;
      got.hasFailed = true;
      if (error instanceof NoAnswer) throw error;
      await fail(error instanceof ServerError ? error : SkippedItem.from(id, error));
      return undefined;
    }
  }

  /** Takes in what was said to the server. The record reads it for names, and so it is sent back. */
  async #fetch(round: Round, got: { isNew: boolean; hasFailed: boolean }) {
    const { record, fail, stop, isAsked } = round;
    const mine = new Set((await record.items()).map(({ id }) => id));
    for (const summary of this.#summaries?.values() ?? []) {
      const { id, kind } = summary;
      if (stop.aborted || isAsked()) return;
      if (!Id.safeParse(id).success || record.skipped(id)) continue;
      if (!knownKind(kind)) {
        got.hasFailed = true;
        await fail(new SkippedItem(id, "newer"));
        continue;
      }
      if (mine.has(id) || !FROM_THE_SERVER.includes(kind)) continue;
      const parsed = await this.#download(round, summary, got);
      if (!parsed) continue;
      const { receivedAt: _, ...item } = parsed;
      try {
        if (await record.add(item)) got.isNew = true;
      } catch (error) {
        got.hasFailed = true;
        await fail(error);
      }
    }
  }

  /** Has the server erase what was erased here. It then refuses these ids too. */
  async #erase({ ask, record }: Round) {
    await record.finishErasing();
    for (const id of await record.erased()) {
      this.#refused.delete(id);
      if (!this.#summaries?.has(id) && !this.#skipped.has(id)) continue;
      await ask(`/v1/items/${id}`, put(undefined));
      this.#summaries?.delete(id);
      this.#skipped.delete(id);
    }
  }

  async #sendFiles({ ask, usage, all, now, stop }: Round, there: Map<string, string>) {
    if (!usage) return;
    for (const path of [...(await usage.list("events")), ...(await usage.list("daily"))]) {
      if (stop.aborted) return;
      const day = /\d{4}-\d\d-\d\d/.exec(path)?.[0] ?? "";
      if (SERVER_EVENTS.test(path) || (!all && day && day < recent(now))) continue;
      const text = await usage.read(path);
      if (text !== undefined && there.get(path) !== etagOf(text))
        await ask(`/v1/files/${path}`, put(text));
    }
  }

  /** Sends what is not on the server as it is here, one at a time and in the order it was received. */
  async #send(round: Round, got: { hasFailed: boolean }) {
    const erased: string[] = [];
    try {
      await this.#sendAll(round, got, erased);
    } finally {
      if (erased.length) await this.#eraseHere(round, erased);
    }
  }

  /** This record is a copy from before these items were erased, and the server has their marks. */
  async #eraseHere({ record, usage, briefs, history, search, fail }: Round, erased: string[]) {
    await eraseItems(record, erased, { usage, briefs, history });
    for (const id of erased) this.#refused.delete(id);
    try {
      await (await search?.())?.erase(await record.items());
    } catch (error) {
      await fail(error); // the next search leaves them out all the same, and drops them
    }
  }

  async #sendAll(round: Round, got: { hasFailed: boolean }, erased: string[]) {
    const { ask, record, fail, stop, isAsked } = round;
    const items = (await record.items()).sort(byReceipt);
    for (const item of items) {
      if (stop.aborted || isAsked()) return;
      if (item.kind === "spending") continue;
      const mine = summaryOf(item);
      const { id, hash } = mine;
      const summary = this.#summaries?.get(id);
      if (this.#skipped.has(id) || (summary && !knownKind(summary.kind))) continue;
      if (summary?.hash === hash) {
        this.#refused.delete(id);
        continue;
      }
      if (this.#refused.get(id) === hash) continue;
      // A different hash may mean a newer format, not a change in redaction.
      if (summary && !(await this.#download(round, summary, got))) continue;
      try {
        await ask(`/v1/items/${id}`, put(toMarkdown(item, { legacy: this.#legacy })));
        this.#summaries?.set(id, mine);
        this.#refused.delete(id);
      } catch (error) {
        if (!(error instanceof ServerError && REFUSED.includes(error.statusCode))) throw error;
        // Only the server of this very record knows what was erased from it.
        if (
          error.statusCode === ERASED &&
          error.record &&
          error.record === (await record.syncId())
        ) {
          erased.push(id);
          continue;
        }
        this.#refused.set(id, hash);
        await fail(error);
      }
    }
  }
}

const recent = (now: Date) => new Date(now.getTime() - RECENT).toISOString().slice(0, 10);
const put = (body: string | undefined) =>
  body === undefined ? { method: "DELETE" } : { method: "PUT", body };

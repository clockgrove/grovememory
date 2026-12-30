/**
 * Serves the memory as one Cloudflare Worker, for one person: run it here with
 * `corepack pnpm exec wrangler dev`.
 *
 * - `/mcp`: the memory tools, the same as over stdio. Any key.
 * - `PUT /v1/items/<id>` takes in one item, as its Markdown file, and `GET` gives it. `GET
 *   /v1/items?since=<receivedAt>` lists those received after that time. Only a key that may write.
 * - `GET /v1/files?since=<day>` lists the events, the summaries and what the owner set. `GET`, `PUT`
 *   and `DELETE /v1/files/<path>` are for one of them. Only a key that may write.
 * - `/v1/changes` is a WebSocket that says when something was said here, and can relay live searches. Only a key
 *   that may write.
 * - `GET /v1/digest?day=<day>`: a day in a few lines of text, with nothing the person said. Any key.
 * - `GET /v1/search`: how the search index does. Only a key that may write.
 * - `/healthz`: 200 when the Worker has its keys and, for a caller with one of them, the record can be
 *   read. Else 503.
 * - `/` and `/page/*`: the owner's page, for the owner alone. See `sign-in.ts`.
 *
 * Whatever is wrong with a key, and wherever else a request goes, the answer is the same 401. The
 * log says only what kind of failure there was.
 */
import { DurableObject } from "cloudflare:workers";
import type { DurableObjectNamespace, R2Bucket } from "@cloudflare/workers-types";
import { groveIndex } from "@clockgrove/groveindex/cloudflare";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { SESSIONS, SessionSwitches, report } from "./session-switches.ts";
import { Bucket, etagsIn } from "./bucket.ts";
import { Checker, PrivateValue } from "./check.ts";
import { digestOf } from "./digest.ts";
import { kindOf } from "./failure.ts";
import { fromMarkdown, Id, type Item, SkippedItem, Time, toMarkdown } from "./items.ts";
import { entriesIn, entryOf } from "./keys.ts";
import { GONE, PING, PONG } from "./listen.ts";
import { createServer } from "./mcp.ts";
import { createPage, signedOut } from "./page.ts";
import { BUNDLED } from "./page-bundled.ts";
import { createPageData } from "./page-data.ts";
import { isOn, OFF, pageStoreIn, summaryZone } from "./page-store.ts";
import { ServedRecord } from "./served-record.ts";
import { type SearchEnv, ServerSearch } from "./server-search.ts";
import { type SignInSettings, signIn } from "./sign-in.ts";
import { Name, type NewEvent, Source, Usage } from "./usage.ts";

/** The server of the search index. It has no route here: only this Worker's own code reaches it. */
export { GroveIndexRouter, GroveIndexServer } from "@clockgrove/groveindex/cloudflare";

export interface Env extends SignInSettings, SearchEnv {
  /**
   * `record/` has the items, `events/` what was done, `daily/` its summaries, and `control/` the
   * switch and the words to keep.
   */
  BUCKET: R2Bucket;
  MEMORY: DurableObjectNamespace<Memory>;
  /** A JSON list of the keys' entries. See `keys.ts`. */
  GROVEMEMORY_KEYS: string;
  /** The name decision records show for the person. */
  GROVEMEMORY_ARBITER?: string;
}

const ITEMS = "/v1/items";
const FILES = "/v1/files";
const CHANGES = "/v1/changes";
const DIGEST = "/v1/digest";
const SEARCH = "/v1/search";
const RECORD_ID = "record/record-id";
const KEEP = "control/keep.txt";
/** What the computer writes. The server's own events have a time in their name. */
function sent(path: string) {
  const event = /^events\/\d{4}-\d\d-\d\d\/([a-z]+)\.ndjson$/.exec(path);
  if (event) return Source.safeParse(event[1]).success;
  return path === OFF || path === KEEP || /^daily\/(\d{4}-\d\d-\d\d|before)\.json$/.test(path);
}
const wordsOf = (text: string) => text.split("\n").filter((word) => word);
const isDay = (text: string) => /^\d{4}-\d\d-\d\d$/.test(text);
const isIn = (folder: string, path: string) => path === folder || path.startsWith(`${folder}/`);
const isOfPage = (path: string) => path === "/" || path.startsWith("/page/");
const empty = (status: number, headers = {}) => new Response(null, { status, headers });

/** The answer, or a bare 500 when there is none. */
async function answered(make: () => Promise<Response>): Promise<Response> {
  try {
    return await make();
  } catch (error) {
    console.error(kindOf(error));
    return empty(500);
  }
}

// Keep the verifier across requests without holding on to the Worker's other bindings.
let access: { settings: SignInSettings; identify: ReturnType<typeof signIn> } | undefined;
function owner(request: Request, env: Env) {
  const { GROVEMEMORY_ACCESS_TEAM, GROVEMEMORY_ACCESS_AUD, GROVEMEMORY_OWNER_EMAIL } = env;
  if (
    !access ||
    access.settings.GROVEMEMORY_ACCESS_TEAM !== GROVEMEMORY_ACCESS_TEAM ||
    access.settings.GROVEMEMORY_ACCESS_AUD !== GROVEMEMORY_ACCESS_AUD ||
    access.settings.GROVEMEMORY_OWNER_EMAIL !== GROVEMEMORY_OWNER_EMAIL
  ) {
    const settings = { GROVEMEMORY_ACCESS_TEAM, GROVEMEMORY_ACCESS_AUD, GROVEMEMORY_OWNER_EMAIL };
    access = { settings, identify: signIn(settings) };
  }
  return access.identify(request);
}

export default {
  fetch: (request: Request, env: Env) =>
    answered(async () => {
      const { pathname } = new URL(request.url);
      const memory = () => env.MEMORY.getByName("memory");
      if (pathname === "/healthz") {
        try {
          const keys = entriesIn(env.GROVEMEMORY_KEYS);
          // Reading the record wakes the object that has it, which nobody can do without a key.
          const isAsked = entryOf(request.headers.get("Authorization"), keys);
          return empty(!isAsked || (await memory().isReady()) ? 200 : 503);
        } catch (error) {
          console.error(kindOf(error));
          return empty(503);
        }
      }
      if (isOfPage(pathname)) {
        if (!(await owner(request, env))?.owner) return signedOut(pathname);
        return memory().fetch(request);
      }
      const isFeeder =
        isIn(ITEMS, pathname) ||
        isIn(FILES, pathname) ||
        [CHANGES, SEARCH, SESSIONS].includes(pathname);
      const key = entryOf(request.headers.get("Authorization"), entriesIn(env.GROVEMEMORY_KEYS));
      if (!key || !(isFeeder ? key.scope === "write" : pathname === "/mcp" || pathname === DIGEST))
        return empty(401, { "WWW-Authenticate": "Bearer" });
      return memory().fetch(request);
    }),
  /** Every minute: GroveIndex starts the index's server, updates it and looks after it. */
  scheduled: (_: unknown, env: Env) => groveIndex(env).scheduled(),
};

/** The server's events. Each changes the day's numbers, but for the one of its own start. */
class ServedUsage extends Usage {
  readonly #heard: () => void;

  constructor(storage: Bucket, heard: () => void, deploy: string) {
    super(storage, "server", () => deploy);
    this.#heard = heard;
  }

  override async add(...events: NewEvent[]) {
    await super.add(...events);
    if (events.some(({ kind }) => kind !== "health")) this.#heard();
  }
}

/** Holds every item in memory. There is one, so what one session saves the next one sees. */
export class Memory extends DurableObject<Env> {
  readonly #tell = () => {
    for (const socket of this.ctx.getWebSockets())
      try {
        socket.send("changed");
      } catch {
        // It is closing, and the feeder starts another round after it has another one.
      }
  };
  readonly #usage = new ServedUsage(
    new Bucket(this.env.BUCKET, "", this.ctx.storage.sql),
    this.#tell,
    this.env.GROVEINDEX_DEPLOY.id,
  );
  readonly #checker = new Checker();
  readonly #switches = new SessionSwitches(this.env.BUCKET);
  readonly #search = new ServerSearch(this.env, this.ctx.storage);
  #opening: Promise<ServedRecord> | undefined;

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    // Answered in this object's place, so that it can sleep, and at no charge.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  #open() {
    this.#opening ??= this.#start().catch((error) => {
      this.#opening = undefined; // the next request tries again
      throw error;
    });
    return this.#opening;
  }

  async #start() {
    const files = new Bucket(this.env.BUCKET, "record/", this.ctx.storage.sql);
    const kept = await this.env.BUCKET.get(KEEP);
    if (kept) this.#checker.keep(wordsOf(await kept.text()));
    const record = await ServedRecord.open(files, this.#checker, this.#usage.refused, () => {
      void this.#search.changed();
      return () => {};
    });
    record.heard = this.#tell;
    await this.#usage.add({ kind: "health" });
    return record;
  }

  async isReady(): Promise<boolean> {
    try {
      const record = await this.#open();
      await record.settled();
      return record.skippedItems().length === 0;
    } catch (error) {
      console.error(kindOf(error));
      return false;
    }
  }

  /** Brings the search index one step nearer to the record. */
  override alarm() {
    return this.#search.step(async () => (await this.#open()).settled());
  }

  override fetch(request: Request): Promise<Response> {
    return answered(async () => {
      const { pathname, searchParams } = new URL(request.url);
      const { method } = request;
      if (isOfPage(pathname)) return this.#page(request);
      if (pathname === "/mcp")
        return method === "POST" ? this.#tools(request) : empty(405, { Allow: "POST" });
      if (pathname === DIGEST)
        return method === "GET" ? this.#digest(request.url) : empty(405, { Allow: "GET" });
      if (pathname === SESSIONS) {
        if (method !== "POST") return empty(405);
        const data = report.safeParse(await request.json().catch(() => null));
        if (!data.success) return empty(400);
        return Response.json(await this.#switches.publish(data.data));
      }
      if (pathname === CHANGES) return this.#listen(request);
      if (pathname === SEARCH) return this.#search.state().then(Response.json, () => empty(503));
      if (pathname === ITEMS)
        return method === "GET"
          ? this.#summaries(searchParams.get("since"), request.headers.has("GroveMemory-Skipped"))
          : empty(405, { Allow: "GET" });
      if (pathname === FILES)
        return method === "GET"
          ? this.#files(searchParams.get("since"))
          : empty(405, { Allow: "GET" });
      if (isIn(FILES, pathname)) return this.#file(pathname.slice(FILES.length + 1), request);
      const id = pathname.slice(ITEMS.length + 1);
      if (method === "GET") return this.#give(id, !request.headers.has("GroveMemory-Skipped"));
      if (method === "PUT") return this.#take(id, await request.text());
      if (method !== "DELETE") return empty(405, { Allow: "GET, PUT, DELETE" });
      if (!Id.safeParse(id).success) return empty(400);
      await (await this.#open()).erase(id);
      return empty(204);
    });
  }

  /** This object can sleep while the connection stays open. */
  async #listen(request: Request) {
    if (request.headers.get("Upgrade") !== "websocket")
      return empty(426, { Connection: "Upgrade", Upgrade: "websocket" });
    // One whose network went away without a sign can still be here.
    for (const old of this.ctx.getWebSockets())
      if (Date.now() - this.#spoke(old) > GONE) old.close();
    const { 0: theirs, 1: ours } = new WebSocketPair();
    const owner = request.headers.get("GroveMemory-Searches");
    const searches =
      owner && z.uuidv4().safeParse(owner).success && owner === (await this.#recordId());
    this.ctx.acceptWebSocket(ours, searches ? ["searches"] : []);
    ours.serializeAttachment(Date.now());
    return new Response(null, { status: 101, webSocket: theirs });
  }

  /** When the feeder last gave a sign on a connection: its last question, or when it was made. */
  #spoke(socket: WebSocket): number {
    const answered = this.ctx.getWebSocketAutoResponseTimestamp(socket);
    return answered?.getTime() ?? socket.deserializeAttachment();
  }

  async #lastSign() {
    const times = this.ctx.getWebSockets().map((socket) => this.#spoke(socket));
    return times.length ? new Date(Math.max(...times)).toISOString() : undefined;
  }

  /** What the page's settings show of the search index, only when something is wrong with it. */
  readonly #shown = async () => {
    const { refused } = this.#search;
    return refused ? [{ name: "Texts that search refused", value: `${refused}` }] : [];
  };

  readonly #requests = new Map<
    string,
    { socket: WebSocket; finish: (words: (string | null)[]) => void }
  >();

  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== "string" || data.length > 160000) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const result = z
      .strictObject({ request: z.uuidv4(), words: z.array(z.string().max(500).nullable()).max(50) })
      .safeParse(parsed);
    if (!result.success) return;
    const pending = this.#requests.get(result.data.request);
    if (pending?.socket === socket) pending.finish(result.data.words);
  }

  /** Never keep search words on the Worker. An older feeder can ignore the request. */
  async #words(ids: string[]): Promise<Record<string, string>> {
    const socket = this.ctx.getWebSockets("searches").find((s) => s.readyState === WebSocket.OPEN);
    if (!socket || this.#requests.size >= 16) return {};
    const request = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (words: (string | null)[]) => {
        clearTimeout(timer);
        this.#requests.delete(request);
        resolve(Object.fromEntries(ids.flatMap((id, i) => (words[i] ? [[id, words[i]]] : []))));
      };
      const timer = setTimeout(() => finish([]), 3000);
      this.#requests.set(request, { socket, finish });
      try {
        socket.send(JSON.stringify({ request, ids }));
      } catch {
        finish([]);
      }
    });
  }

  async #pageStore() {
    const store = pageStoreIn(this.env.BUCKET, await this.#open(), this.#tell);
    return {
      ...store,
      searchWords: (ids: string[]) => this.#words(ids),
      checks: this.#usage.storage,
      panel: () => this.#switches.read(),
      switchSession: async (id: string, on: boolean) => {
        const saved = await this.#switches.turn(id, on);
        if (saved) this.#tell();
        return saved;
      },
      heard: () => this.#lastSign(),
      server: this.#shown,
    };
  }

  async #digest(url: string) {
    const { origin, searchParams } = new URL(url);
    const day = searchParams.get("day") ?? undefined;
    if (day !== undefined && !isDay(day)) return empty(400);
    const text = await digestOf(await this.#pageStore(), `${origin}/`, day);
    return new Response(text, { headers: { "Cache-Control": "no-store" } });
  }

  #page(request: Request) {
    const page = createPage({
      data: async () => createPageData(await this.#pageStore()),
      opened: (ids) =>
        this.#usage.add(...ids.map((message) => ({ kind: "opened" as const, message }))),
      files: BUNDLED,
      // Only the Worker can call this binding, after verifying Access.
      identify: async () => ({ owner: true }),
    });
    return page(request);
  }

  /** Every call stands alone, with no session to lose when this object starts anew. */
  async #tools(request: Request) {
    const session = request.headers.get("GroveMemory-Session");
    const server = createServer({
      timeZone: () => summaryZone(this.env.BUCKET),
      record: await this.#open(),
      search: this.#search,
      arbiter: this.env.GROVEMEMORY_ARBITER,
      usage: this.#usage,
      session: Name.safeParse(session).data,
      isOn: async () =>
        (await isOn(this.env.BUCKET)) &&
        (!session ||
          !(await this.#switches.read()).sessions.some((one) => one.id === session && !one.on)),
      saveWords: async (search, words, at) => {
        // Connections can overlap during a reconnect. Make just one attempt.
        const socket = this.ctx
          .getWebSockets("searches")
          .find((s) => s.readyState === WebSocket.OPEN);
        socket?.send(JSON.stringify({ search, words, at }));
      },
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  }

  /** 201 when it is new, 200 when its id was here, 409 as another kind, 410 with the record's id when it was erased, 422 when it has a private value. */
  async #take(id: string, markdown: string) {
    let item: Item;
    try {
      item = fromMarkdown(markdown);
    } catch {
      return empty(400);
    }
    if (item.id !== id) return empty(400);
    const { receivedAt: _, ...fresh } = item;
    const record = await this.#open();
    try {
      const did = await record.put(fresh);
      // A feeder erases its copy only on the word of its own record's server.
      if (did === "erased") return empty(410, { "GroveMemory-Record": await this.#recordId() });
      return empty({ added: 201, changed: 200, same: 200, "another kind": 409 }[did]);
    } catch (error) {
      if (error instanceof SkippedItem) return empty(409);
      if (error instanceof PrivateValue) return empty(422);
      throw error;
    }
  }

  /** What the record holds, or what it received after a time, in the order they were received. */
  async #summaries(since: string | null, reportSkipped: boolean) {
    if (since !== null && !Time.safeParse(since).success) return empty(400);
    const record = await this.#open();
    const summaries = await record.summaries(since ?? "");
    return Response.json(
      reportSkipped ? { items: summaries, skipped: record.skippedItems() } : summaries,
    );
  }

  async #give(id: string, legacy: boolean) {
    const item = Id.safeParse(id).success ? await (await this.#open()).get(id) : undefined;
    return item ? new Response(toMarkdown(item, { legacy })) : empty(404);
  }

  /** The etag of each file by its path, from a day on or all. */
  async #files(since: string | null) {
    if (since !== null && !isDay(since)) return empty(400);
    const found = await Promise.all([
      ...["events/", "daily/"].map((folder) =>
        etagsIn(this.env.BUCKET, folder, since === null ? undefined : folder + since),
      ),
      etagsIn(this.env.BUCKET, "control/"),
    ]);
    return Response.json(Object.fromEntries(found.flatMap((some) => [...some])), {
      headers: {
        "GroveMemory-Sessions": "1",
        "GroveMemory-Judging": "1",
        "GroveMemory-Record": await this.#recordId(),
      },
    });
  }

  async #recordId() {
    return (await (await this.env.BUCKET.get(RECORD_ID))?.text()) ?? "unclaimed";
  }

  async #file(path: string, request: Request) {
    const { BUCKET } = this.env;
    if (path === "record-id") {
      if (request.method === "GET") return new Response(await this.#recordId());
      if (request.method !== "PUT") return empty(405);
      const id = await request.text();
      if (!z.uuidv4().safeParse(id).success) return empty(400);
      // Two first rounds can both see an unclaimed server. Only the winner may proceed.
      const onlyIf = new Headers({ "If-None-Match": "*" });
      const made = await BUCKET.put(RECORD_ID, id, { onlyIf });
      return new Response(made ? id : await this.#recordId());
    }
    if (request.method === "GET") {
      const file = path.startsWith("events/") ? await BUCKET.get(path) : null;
      return file ? new Response(await file.text()) : empty(404);
    }
    if (request.method === "DELETE" && path === OFF) await BUCKET.delete(path);
    else if (request.method === "PUT" && sent(path)) {
      const text = await request.text();
      await BUCKET.put(path, text);
      if (path === KEEP) {
        await this.#open(); // its start reads the list too, and must not set an older one after this
        this.#checker.keep(wordsOf(text));
      }
    } else return empty(405);
    return empty(200);
  }
}

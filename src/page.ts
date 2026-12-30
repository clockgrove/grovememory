/**
 * The owner's page: every request for `/` and `/page/*`, on the web's own Request and Response, so
 * that a Worker and `src/page-local.ts` run the same code. `createPage` gives the one function.
 *
 * Whoever serves it says who calls, with `identify`. Without it nobody is let in. That is the only
 * place where a caller is let in, and it comes before anything else is looked at.
 *
 * | Route                       | What it gives or does                                    |
 * | --------------------------- | -------------------------------------------------------- |
 * | `GET /`                     | The page                                                 |
 * | `GET /page/<file>`          | Its style, scripts and fonts                             |
 * | `GET /page/overview`        | Health, the four numbers and what to review: `range`     |
 * | `GET /page/decisions`       | Every decision, in short                                 |
 * | `GET /page/decision`        | One with its history and source: `id`                    |
 * | `POST /page/previews`       | Redacted search previews by id |
 * | `GET /page/feed`            | Session deliveries: `only`, `before` |
 * | `GET /page/activity`        | What happened, newest first: `range`, `show`, `before`   |
 * | `GET /page/settings`        | The switch, the sessions and the server                  |
 * | `POST /page/audience` | A permission: `id`, `decision`, `all` |
 * | `POST /page/add` | A decision: `id`, `text`, `applies` |
 * | `POST /page/reword` | A sentence: `id`, `decision`, `text` |
 * | `POST /page/check` | Answer or skip a check: `id`, `choice` |
 * | `POST /page/uncheck` | Undo a check: `id` |
 * | `POST /page/tap`            | A correction: `id`, `decision`, `says`, `sampled`        |
 * | `POST /page/undo`           | Takes a correction back: `id`                            |
 * | `POST /page/session`        | One connected session: `id`, `on`                         |
 * | `POST /page/off`            | The switch: `off`                                        |
 */
import { filters } from "./activity-feed.ts";
import { z } from "zod";
import { kindOf } from "./failure.ts";
import { PrivateValue } from "./check.ts";
import { add, audience, reword, SentenceConflict } from "./owner.ts";
import { choices } from "./judge-checks.ts";
import { Id } from "./items.ts";
import { type PageData, RANGES, SAYS, SHOWS } from "./page-data.ts";

/** Who calls, or undefined to refuse. One that throws refuses too. */
export type Identify = (request: Request) => Promise<{ owner: true } | undefined>;

/** The page's files by the name they are served under, with the type each is served as. */
export const PAGE_FILES = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "activity.js": "text/javascript; charset=utf-8",
  "chart.js": "text/javascript; charset=utf-8",
  "deck.js": "text/javascript; charset=utf-8",
  "elements.js": "text/javascript; charset=utf-8",
  "markdown.js": "text/javascript; charset=utf-8",
  "marked.js": "text/javascript; charset=utf-8",
  "score.js": "text/javascript; charset=utf-8",
  "view.js": "text/javascript; charset=utf-8",
  "memory.js": "text/javascript; charset=utf-8",
  "familjen.woff2": "font/woff2",
  "italic.woff2": "font/woff2",
  "geist-mono.woff2": "font/woff2",
  "acorn.webp": "image/webp",
  "icon.png": "image/png",
  "logo.png": "image/png",
  "squirrel.webp": "image/webp",
  "stump.webp": "image/webp",
} as const;
export type PageFile = keyof typeof PAGE_FILES;
export type PageFiles = Record<PageFile, string | Uint8Array<ArrayBuffer>>;

const HEADERS = {
  "cache-control": "no-store",
  // No script or style but the page's own files. Trusted types make the browser itself refuse to
  // read any text as markup.
  "content-security-policy": [
    "default-src 'none'",
    ...["script-src 'self'", "style-src 'self'", "font-src 'self'", "connect-src 'self'"],
    ...["img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"],
    ...["require-trusted-types-for 'script'", "trusted-types 'none'"],
  ].join("; "),
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};

const SIGN_IN = `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign in</title><p>Sign in</p></html>`;

/** An answer that is no more than its status. */
const bare = (status: number, headers = {}) =>
  new Response(null, { status, headers: { ...HEADERS, ...headers } });
const json = (value: unknown) => Response.json(value, { headers: HEADERS });

export function signedOut(path: string) {
  return path === "/"
    ? new Response(SIGN_IN, {
        status: 401,
        headers: { ...HEADERS, "content-type": PAGE_FILES["index.html"] },
      })
    : bare(401);
}

const Range = z.enum(RANGES).default("7d");
const Asked = {
  overview: z.strictObject({ range: Range }),
  decisions: z.strictObject({}),
  decision: z.strictObject({ id: Id }),
  feed: z.strictObject({
    only: z.enum(filters).optional(),
    before: z.string().max(200).optional(),
  }),
  activity: z.strictObject({
    range: Range,
    show: z.enum(SHOWS).default("all"),
    before: z.string().max(200).optional(),
  }),
  settings: z.strictObject({}),
};
const Sent = {
  previews: z.strictObject({ ids: z.array(z.uuidv4()).min(1).max(50) }),
  check: z.strictObject({ id: Id, choice: z.enum(choices) }),
  uncheck: z.strictObject({ id: Id }),
  add,
  audience,
  reword,
  /** The page picks the id, so sending a tap again after a lost answer saves it once. */
  tap: z.strictObject({ id: Id, decision: Id, says: z.enum(SAYS), sampled: z.boolean() }),
  undo: z.strictObject({ id: Id }),
  session: z.strictObject({ id: z.string(), on: z.boolean() }),
  off: z.strictObject({ off: z.boolean() }),
};

const has = <T extends object>(table: T, name: string): name is Extract<keyof T, string> =>
  Object.hasOwn(table, name);

export function createPage({
  opened,
  data,
  files,
  identify = async () => undefined,
}: {
  opened?: (ids: string[]) => Promise<void>;
  /** Asked for only once the owner is let in. */
  data: () => PageData | Promise<PageData>;
  files: PageFiles;
  identify?: Identify;
}): (request: Request) => Promise<Response> {
  const isOwner = async (request: Request) => {
    try {
      return (await identify(request))?.owner === true;
    } catch (error) {
      console.error(`sign-in: ${kindOf(error)}`);
      return false;
    }
  };

  const file = (name: PageFile) =>
    new Response(files[name], {
      headers: {
        ...HEADERS,
        "content-type": PAGE_FILES[name],
        ...(/\.(woff2|png|webp)$/.test(name) && { "cache-control": "private, max-age=604800" }),
      },
    });

  const read = async (url: URL, name: string): Promise<Response> => {
    if (url.pathname === "/") return file("index.html");
    if (has(PAGE_FILES, name) && name !== "index.html") return file(name);
    if (!has(Asked, name)) return bare(404);
    const asked = Asked[name].safeParse(Object.fromEntries(url.searchParams));
    if (!asked.success) return bare(400);
    // The name picked the schema, which TypeScript does not follow.
    const answer = await (await data())[name](asked.data as never);
    return answer === undefined ? bare(404) : json(answer);
  };

  const write = async (request: Request, url: URL, name: string): Promise<Response> => {
    if (!has(Sent, name)) return bare(404);
    // Another site can make a browser send a signed-in request, but neither from here nor as JSON.
    if (request.headers.get("origin") !== url.origin) return bare(403);
    if (request.headers.get("content-type") !== "application/json") return bare(415);
    const sent = Sent[name].safeParse(await request.json().catch(() => undefined));
    if (!sent.success) {
      const issue = sent.error.issues.find((one) => one.path[0] === "text");
      return issue
        ? Response.json({ error: issue.message }, { status: 400, headers: HEADERS })
        : bare(400);
    }
    const answer = await (await data())[name](sent.data as never);
    return answer === undefined ? bare(404) : json(answer);
  };

  return async (request) => {
    const url = new URL(request.url);
    if (!(await isOwner(request))) return signedOut(url.pathname);
    const name = url.pathname.startsWith("/page/") ? url.pathname.slice("/page/".length) : "";
    try {
      const cases = request.headers.get("X-Opened-Cases");
      if (cases && url.pathname.startsWith("/page/")) {
        const ids = z.array(Id).max(32).safeParse(cases.split(","));
        if (ids.success) await opened?.(ids.data);
      }
      if (request.method === "GET") return await read(url, name);
      if (request.method === "POST") return await write(request, url, name);
      return bare(405, { allow: "GET, POST" });
    } catch (error) {
      if (error instanceof SentenceConflict)
        return Response.json({ error: error.message }, { status: 409, headers: HEADERS });
      if (error instanceof PrivateValue)
        return Response.json({ error: error.message }, { status: 400, headers: HEADERS });
      console.error(
        `page ${request.method} ${has(Asked, name) || has(Sent, name) ? name : ""}: ${kindOf(error)}`,
      );
      return bare(500);
    }
  };
}

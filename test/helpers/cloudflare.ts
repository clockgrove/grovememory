/**
 * Stands in for Cloudflare's API, on this machine: one account, empty at first. What it takes and
 * gives has the shape of the published schema, https://github.com/cloudflare/api-schemas, in the
 * parts that are used. What it was never asked for in that shape, it refuses.
 */
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { z } from "zod";

const ACCOUNT = "0a".repeat(16);
const TEAM = "frosty-moon-7a3b";
export const AUD = "0b".repeat(32);
/** A token as the owner makes it for the index's server. */
export const INDEX_TOKEN = "cfat_for-the-index";

const Policy = z.object({
  name: z.string(),
  decision: z.enum(["allow", "deny", "non_identity", "bypass"]),
  include: z.array(z.object({ email: z.object({ email: z.email() }) })).min(1),
  precedence: z.int().optional(),
});
const Overrides = z.array(
  z.strictObject({ path_pattern: z.string().regex(/^\//), behavior: z.literal("public") }),
);
const App = z.object({
  type: z.literal("self_hosted"),
  domain: z.string(),
  name: z.string(),
  destinations: z.array(
    z.object({ type: z.literal("public"), uri: z.string(), overrides: Overrides.optional() }),
  ),
  allowed_idps: z.array(z.string()),
  auto_redirect_to_identity: z.boolean(),
  app_launcher_visible: z.boolean(),
  http_only_cookie_attribute: z.boolean(),
  same_site_cookie_attribute: z.enum(["none", "lax", "strict"]).optional(),
  session_duration: z.string().regex(/^\d+[mh]$/),
  policies: z.array(Policy),
});
const Idp = z.strictObject({
  name: z.string(),
  type: z.literal("onetimepin"),
  config: z.strictObject({}),
});

const Time = z.int().transform((ms) => new Date(ms).toISOString());
const Query = z.object({
  queryId: z.string(),
  view: z.literal("events"),
  limit: z.int().max(2000),
  offset: z.string().optional(),
  timeframe: z.strictObject({ from: Time, to: Time }),
  parameters: z.strictObject({
    filters: z.array(
      z.strictObject({
        key: z.string(),
        operation: z.literal("eq"),
        type: z.literal("string"),
        value: z.string(),
      }),
    ),
  }),
});

export const PERMISSIONS = [
  "Workers Scripts Write",
  "Workers R2 Storage Write",
  "Workers Containers Write",
  "Access: Apps and Policies Write",
  "Access: Organizations, Identity Providers, and Groups Write",
  "Account API Tokens Read",
];

/** What the account has. */
const nothing = () => ({
  permissions: PERMISSIONS,
  subdomain: undefined as string | undefined,
  hasTeam: false,
  idps: [] as (z.infer<typeof Idp> & { id: string })[],
  apps: [] as (z.infer<typeof App> & { id: string; aud: string })[],
  worker: undefined as
    | {
        tag?: string;
        secrets: Record<string, string>;
        index: Record<string, unknown>;
        observability?: unknown;
      }
    | undefined,
  schedules: [] as { cron: string }[],
  /** The server of the search index. */
  container: false,
  /** The image that Wrangler had made ready for it. */
  image: undefined as string | undefined,
  /** Where each bucket is, and the names in it. */
  buckets: {} as Record<string, { location: string; names: string[] }>,
  /** The lines of the Worker's log, the oldest first. */
  logs: [] as string[],
  indexToken: { bucket: "grovememory-index" as string | undefined },
});

export async function fakeCloudflare() {
  const has = nothing();
  /** Each call that changes something, once it was done. */
  const changes: string[] = [];
  /** Called before each such call. One that throws lets the call fail, with nothing changed. */
  const on = { change: (_: string) => {} };

  class Refusal extends Error {
    readonly status: number;
    readonly code: number;
    constructor(status: number, code: number, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  const missing = (code: number) => new Refusal(404, code, "It is not there.");
  const may = (permission: string) => {
    if (!has.permissions.includes(permission))
      throw new Refusal(403, 10000, "Authentication error");
  };

  const answer = (
    method: string,
    path: string,
    body: Buffer,
    bearer = "",
    isForced = false,
  ): unknown => {
    const json = () => JSON.parse(body.toString() || "null");
    const [area = "", ...rest] = path.split("/");
    const route = `${method} ${path}`;
    if (area === "tokens") {
      if (rest[0] === "verify")
        return { id: bearer.endsWith(INDEX_TOKEN) ? "t2" : "t1", status: "active" };
      may("Account API Tokens Read");
      if (rest[0] === "t2") {
        const name = "Workers R2 Storage Bucket Item Write";
        const resource = `com.cloudflare.edge.r2.bucket.${ACCOUNT}_default_${has.indexToken.bucket}`;
        const permission_groups = [{ id: "g1", name }];
        const policy = { id: "p2", effect: "allow", permission_groups };
        return {
          id: "t2",
          status: "active",
          policies: [{ ...policy, resources: has.indexToken.bucket ? { [resource]: "*" } : {} }],
        };
      }
      const permission_groups = has.permissions.map((name) => ({ id: name, name }));
      const resources = { [`com.cloudflare.api.account.${ACCOUNT}`]: "*" };
      const policies = [{ id: "p1", effect: "allow", permission_groups, resources }];
      return { id: "t1", status: "active", policies };
    }
    if (route === "POST workers/observability/telemetry/query") {
      may("Workers Observability Read");
      const { offset = "", parameters, timeframe } = Query.parse(json());
      const events = has.logs
        .map((line, at) => ({ source: JSON.parse(line), $metadata: { id: `${at}` } }))
        .filter(({ source }) =>
          parameters.filters.every(
            ({ key, value }) =>
              (key === "$metadata.service" ? "grovememory" : source[key]) === value,
          ),
        )
        .filter(({ source: { at } }) => at >= timeframe.from && at < timeframe.to)
        .reverse();
      const from = events.findIndex(({ $metadata }) => $metadata.id === offset) + 1;
      return { events: { events: events.slice(from, from + 2) }, statistics: {} };
    }
    if (area === "workers") {
      may("Workers Scripts Write");
      if (route === "GET workers/subdomain") {
        if (!has.subdomain) throw missing(10007);
        return { subdomain: has.subdomain };
      }
      if (route === "PUT workers/subdomain") {
        has.subdomain = z.strictObject({ subdomain: z.string().min(1) }).parse(json()).subdomain;
        return { subdomain: has.subdomain };
      }
      if (route === "PUT workers/scripts/grovememory") {
        if (!has.buckets.grovememory) throw new Refusal(400, 10085, "The bucket does not exist.");
        const said = /name="metadata"[^{]*(\{.*\})\r\n/.exec(body.toString("latin1"))?.[1];
        const { bindings, annotations, observability } = JSON.parse(said ?? "") as {
          bindings: { name: string; type: string; text?: string }[];
          annotations?: Record<string, string>;
          observability?: unknown;
        };
        const secrets = bindings.flatMap(({ name, type, text }) =>
          type === "secret_text" ? [[name, text]] : [],
        );
        const index = bindings.find(({ name }) => name === "GROVEINDEX_SETTINGS")?.text ?? "{}";
        has.worker = {
          tag: annotations?.["workers/tag"],
          secrets: { ...has.worker?.secrets, ...Object.fromEntries(secrets) },
          index: JSON.parse(index),
          observability,
        };
        return { id: "grovememory", etag: "e", startup_time_ms: 5, deployment_id: "0c".repeat(16) };
      }
      if (route === "GET workers/workers/grovememory" && has.worker)
        return {
          id: "w1",
          name: "grovememory",
          subdomain: { enabled: true, previews_enabled: false },
        };
      if (route === "GET workers/services/grovememory") {
        if (!has.worker) throw missing(10090);
        const script = { id: "grovememory", tag: "t", last_deployed_from: "wrangler" };
        return { id: "grovememory", default_environment: { environment: "production", script } };
      }
      if (route === "GET workers/scripts/grovememory/deployments" && has.worker) {
        const versions = [{ version_id: "v1", percentage: 100 }];
        return { deployments: [{ id: "d1", source: "wrangler", versions }] };
      }
      if (path.startsWith("workers/scripts/grovememory/versions/") && has.worker) {
        const class_name = "GroveIndexServer";
        const binding = { type: "durable_object_namespace", class_name, namespace_id: "n1" };
        const containers = [{ class_name, name: "grovememory-groveindexserver" }];
        return { id: rest[3], resources: { bindings: [binding], script_runtime: { containers } } };
      }
      if (path.endsWith("grovememory/subdomain")) return { enabled: true, previews_enabled: false };
      if (!has.worker) throw missing(10007);
      if (route === "DELETE workers/scripts/grovememory") {
        if (!isForced) throw new Refusal(400, 10064, "Its Durable Objects are still there.");
        has.worker = undefined;
        return null;
      }
      if (path === "workers/scripts/grovememory/schedules") {
        if (method === "PUT") has.schedules = z.array(z.object({ cron: z.string() })).parse(json());
        return { schedules: has.schedules };
      }
      const names = Object.keys(has.worker.secrets).map((name) => ({ name, type: "secret_text" }));
      if (route === "GET workers/scripts/grovememory/secrets") return names;
      if (route === "GET workers/scripts/grovememory/settings")
        return { annotations: { "workers/tag": has.worker.tag }, bindings: names };
    }
    if (area === "r2") {
      may("Workers R2 Storage Write");
      if (route === "POST r2/buckets") {
        const made = z.strictObject({ name: z.string(), locationHint: z.string().optional() });
        const { name, locationHint = "wnam" } = made.parse(json());
        has.buckets[name] = { location: locationHint.toUpperCase(), names: [] };
        return { name };
      }
      const [, name = "", part] = rest;
      const bucket = has.buckets[name];
      if (!bucket) throw missing(10006);
      if (method === "GET")
        return part
          ? bucket.names.slice(0, 1000).map((key) => ({ key }))
          : { name, location: bucket.location };
      if (method === "DELETE" && part) {
        const gone = new Set(z.array(z.string()).min(1).max(1000).parse(json()));
        bucket.names = bucket.names.filter((key) => !gone.has(key));
        return [...gone].map((key) => ({ key }));
      }
      if (method === "DELETE") {
        if (bucket.names.length) throw new Refusal(409, 10008, "The bucket is not empty.");
        delete has.buckets[name];
        return {};
      }
    }
    if (area === "containers") {
      may("Workers Containers Write");
      if (route === "POST containers/image-preparations") {
        has.image = z.strictObject({ image: z.string() }).parse(json()).image;
        return { status: "ready" };
      }
      if (route === "POST containers/applications") has.container = true;
      if (path !== "containers/applications" && !has.container) throw missing(1000);
      const application = {
        ...{ id: "n1", name: "grovememory-groveindexserver", scheduling_policy: "durable_object" },
        durable_objects: { namespace_id: "n1" },
      };
      if (method === "DELETE") has.container = false;
      if (path !== "containers/applications" || method !== "GET") return application;
      return has.container ? [application] : [];
    }
    if (area === "access") {
      const [kind, id] = rest;
      if (kind === "organizations") {
        may("Access: Organizations, Identity Providers, and Groups Write");
        if (method === "POST") {
          z.strictObject({ name: z.string() }).parse(json());
          has.hasTeam = true;
        }
        if (!has.hasTeam) throw new Refusal(403, 9999, "access.api.error.not_enabled");
        return { name: "Page", auth_domain: `${TEAM}.cloudflareaccess.com` };
      }
      if (!has.hasTeam) throw new Refusal(403, 9999, "access.api.error.not_enabled");
      if (kind === "identity_providers") {
        if (method === "GET") return has.idps;
        const made = { ...Idp.parse(json()), id: "pin-1" };
        has.idps.push(made);
        return made;
      }
      may("Access: Apps and Policies Write");
      if (method === "GET") return has.apps;
      const at = has.apps.findIndex((app) => app.id === id);
      if (id && at < 0) throw missing(11021);
      if (method === "DELETE") return has.apps.splice(at, 1)[0];
      const app = { ...App.parse(json()), id: id ?? "app-1", aud: AUD };
      if (id) has.apps[at] = app;
      else has.apps.push(app);
      return app;
    }
    throw missing(7003);
  };

  const server = createServer(async (incoming, outgoing) => {
    const { method = "GET", url = "" } = incoming;
    const body = await buffer(incoming);
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const path = pathname.replace(`/accounts/${ACCOUNT}/`, "");
    let status = 200;
    let errors: { code: number; message: string }[] = [];
    let result: unknown = null;
    try {
      const isChange = method !== "GET";
      if (isChange) on.change(`${method} ${path}`);
      result =
        pathname === "/accounts"
          ? [{ id: ACCOUNT, name: "Example" }]
          : answer(
              method,
              path,
              body,
              incoming.headers.authorization,
              searchParams.get("force") === "true",
            );
      // Each page of these lists is the whole list again, and no reader is to go on for long.
      const page = Number(searchParams.get("page") ?? 1);
      if (page > 2 || (page > 1 && pathname === "/accounts")) throw missing(7003);
      if (isChange) changes.push(`${method} ${path}`);
    } catch (error) {
      const { status: refused = 400, code = 10001 } = error as Partial<Refusal>;
      status = refused;
      errors = [{ code: Number(code) || 10001, message: (error as Error).message }];
    }
    const count = Array.isArray(result) ? result.length : 1;
    const result_info = { page: 1, per_page: 1000, count, total_count: count, total_pages: 1 };
    outgoing.writeHead(status, { "content-type": "application/json" });
    outgoing.end(
      JSON.stringify({ success: status === 200, errors, messages: [], result, result_info }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" ? address?.port : 0;
  const base = `http://127.0.0.1:${port}`;
  return {
    has,
    changes,
    on,
    /** For both the SDK and Wrangler. */
    env: {
      CLOUDFLARE_API_TOKEN: "cfat_made-for-the-test",
      CLOUDFLARE_BASE_URL: base,
      CLOUDFLARE_API_BASE_URL: base,
    },
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

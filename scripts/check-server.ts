/** Looks at the deployed server from outside, as anyone could, and with the key of a session. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Deploy } from "../src/server-search.ts";

export interface Server {
  url: string;
  /** The name of the Access team. */
  team: string;
  /** The key of a session. */
  key: string;
  /** The key of the feeder. */
  feeder: string;
  /** The tag of the version that is deployed. */
  tag: string;
  /** Deploys it again, unless that was just done. GroveIndex tries an update that it gave up only then. */
  again?: () => Promise<unknown>;
  say: (line: string) => void;
}
/** What each of GroveIndex's reasons for giving up an update says of the new server. */
const WHY: Record<NonNullable<Deploy["failed"]>["reason"], string> = {
  stopped: "stopped",
  running: "was running, but not ready in time",
  unreachable: "could not be reached",
  "version-mismatch": "was not the deployed version",
  timeout: "was not ready in time",
};

/** Says what is not as it should be. */
export type Check = (server: Server) => Promise<string[]>;

export async function checkServer(
  { url, team, key, feeder, tag, again, say }: Server,
  { fetch = globalThis.fetch, forMs = 120_000, startMs = 900_000, pauseMs = 3000 } = {},
): Promise<string[]> {
  const ask = async (path: string, init?: RequestInit) => {
    const answer = await fetch(new URL(path, url), {
      ...{ redirect: "manual", signal: AbortSignal.timeout(30_000) },
      ...init,
    });
    await answer.body?.cancel();
    return answer;
  };
  const asksForSignIn = async (path: string) => {
    const { status, headers } = await ask(path);
    const to = URL.parse(headers.get("Location") ?? "");
    return status === 302 && to?.hostname === `${team}.cloudflareaccess.com`;
  };
  const checks: Record<string, () => Promise<boolean>> = {
    "/ does not ask for a sign-in": () => asksForSignIn("/"),
    "/page/overview does not ask for a sign-in": () => asksForSignIn("/page/overview"),
    "/mcp does not refuse a wrong key": async () => {
      const headers = { Authorization: "Bearer gidx_default_none_none" };
      return (await ask("/mcp", { method: "POST", headers })).status === 401;
    },
    "/v1/items does not refuse a caller without a key": async () =>
      (await ask("/v1/items")).status === 401,
    "/mcp does not take the session's key": async () => {
      const requestInit = { headers: { Authorization: `Bearer ${key}` } };
      const to = new StreamableHTTPClientTransport(new URL("/mcp", url), { fetch, requestInit });
      const client = new Client({ name: "deploy", version: "1" });
      await client.connect(to as Transport);
      try {
        return (await client.listTools()).tools.length > 0;
      } finally {
        await client.close();
      }
    },
    "/healthz does not say that the record can be read": async () =>
      (await ask("/healthz", { headers: { Authorization: `Bearer ${key}` } })).status === 200,
  };
  /** What is still not so of the search index. */
  let left = "the search index has not started, and the Worker's log says why";
  let said = "";
  const waits = (why: string) => {
    if (why !== said) say(`Waiting: ${why}.`);
    said = left = why;
    return false;
  };
  /** The deploy whose update was given up and what is said of it, and one that was made again since. */
  let givenUp: { id: string; what: string } | undefined;
  let old: string | undefined;
  /**
   * Asking for it also starts the index's server, which takes longest the first time. GroveIndex gives
   * an update 10 minutes, and `startMs` is longer, to hear of that.
   */
  const searches = async () => {
    const headers = { Authorization: `Bearer ${feeder}` };
    const answer = await fetch(new URL("/v1/search", url), { headers });
    if (!answer.ok) return waits("the search index has not started, and the Worker's log says why");
    const { server, deploy } = (await answer.json()) as {
      server?: Record<string, string>;
      deploy?: Deploy;
    };
    if (deploy?.tag !== tag || deploy.id === old)
      return waits("the Worker still answers with its old version");
    if (deploy.failed) {
      const { at, reason, exitCode } = deploy.failed;
      const code = exitCode === undefined ? "" : ` with exit code ${exitCode}`;
      const what = `update of the search index's server was given up at ${at}, as the new one ${WHY[reason]}${code}`;
      givenUp = { id: deploy.id, what };
      left = `the ${what}. The old one goes on. The Worker's log can say more. Run this again to try again`;
      return true;
    }
    if (!deploy.isServing)
      return waits("the search index's old server still answers, while the new one starts");
    left = "";
    if (server?.wantedRegion)
      say(
        `The index's server runs in ${server.region}, and its bucket is in ${server.wantedRegion}. It works, and is slower. Cloudflare chooses again at each start.`,
      );
    return true;
  };
  // A new address and a change in Access take a while to be known everywhere.
  const from = Date.now();
  const isSo = async (check: () => Promise<boolean>, until = from + forMs) => {
    for (;;) {
      if (await check().catch(() => false)) return true;
      if (Date.now() + pauseMs > until) return false;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  };
  const seen = await Promise.all(
    Object.entries(checks).map(async ([wrong, check]) => ((await isSo(check)) ? [] : [wrong])),
  );
  const wrong = seen.flat();
  await isSo(searches, from + startMs);
  if (givenUp && again) {
    say(`An earlier ${givenUp.what}. It is deployed again.`);
    old = givenUp.id;
    await again();
    await isSo(searches, Date.now() + startMs);
  }
  if (left) wrong.push(left);
  return wrong;
}

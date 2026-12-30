/**
 * Serves the owner's page on this machine over made-up data, for whoever works on it:
 *
 *     node src/page-local.ts [--data some|much|none|stale|score|first|broken] [--port 8113] [--fail]
 *
 * `--fail` lets every tap and the switch fail, to see that none is shown as saved. The files are read
 * again for each request, so a change shows after a reload.
 *
 * It lets in whoever asks, so it holds made-up data only, listens on this machine's own address, and
 * answers only to that address: another site cannot reach it under a name of its own.
 */
import { createServer, type IncomingMessage } from "node:http";
import { buffer } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { createPage, type Identify } from "./page.ts";
import { createPageData, type PageStore } from "./page-data.ts";
import { readPageFiles } from "./page-files.ts";
import { KINDS, type MadeUp, madeUp } from "./page-made-up.ts";

const HERE = "127.0.0.1";

async function requestOf(incoming: IncomingMessage) {
  const { method = "GET", url = "/", headers } = incoming;
  const isRead = method === "GET" || method === "HEAD";
  return new Request(new URL(url, `http://${headers.host}`), {
    method,
    headers: Object.entries(headers).flatMap(([name, value]): [string, string][] =>
      value === undefined ? [] : [[name, String(value)]],
    ),
    ...(!isRead && { body: await buffer(incoming) }),
  });
}

/** Starts it, and gives its address and a way to stop it. */
export async function serveMadeUp({
  data = "some",
  store,
  port = 0,
  fail = false,
}: {
  data?: MadeUp;
  store?: PageStore;
  port?: number;
  fail?: boolean;
} = {}) {
  const pageData = createPageData(store ?? (await madeUp(data)));
  const no = async () => {
    throw new Error("It was asked to fail.");
  };
  const answers = fail ? { ...pageData, tap: no, undo: no, session: no, off: no } : pageData;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const page = createPage({ data: () => answers, files: await readPageFiles(), identify });
      const response = await page(await requestOf(incoming));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, HERE, resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("It has no port.");
  const url = `http://${HERE}:${address.port}`;
  /** The one place where someone is let in without signing in. */
  const identify: Identify = async (request) =>
    new URL(request.url).origin === url ? { owner: true } : undefined;
  return { url, stop: () => new Promise((resolve) => server.close(resolve)) };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      data: { type: "string", default: "some" },
      port: { type: "string", default: "8113" },
      fail: { type: "boolean", default: false },
    },
  });
  const data = KINDS.find((kind) => kind === values.data);
  if (!data) throw new Error(`--data is one of ${KINDS.join(", ")}.`);
  const { url } = await serveMadeUp({ data, port: Number(values.port), fail: values.fail });
  console.log(`The page over made-up data (${data}): ${url}/`);
}

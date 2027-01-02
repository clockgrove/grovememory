import type { PastScan } from "./past-copy.ts";
import { isSearchOnly, decisionsOff } from "./search-only.ts";
import { localRecord, recordPathError, setting } from "./local-settings.ts";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { SessionError, SetupError } from "./failure.ts";
import { isPast } from "./past-tools.ts";
import { past } from "./past.ts";
import { outside, writable, writeFailure } from "./sandbox.ts";
import { projectName } from "./items.ts";
import { openProjects } from "./open.ts";
import { readSecret } from "./models.ts";

const { GROVEMEMORY_SERVER: override } = process.env;

function connectionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code } = error as NodeJS.ErrnoException;
  switch (code) {
    case "ERR_ACCESS_DENIED":
    case "EACCES":
    case "EPERM":
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "ENETDOWN":
    case "ENETUNREACH":
    case "EHOSTUNREACH":
    case "ETIMEDOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
      return true;
    default:
      return connectionFailure(error.cause);
  }
}

export async function call(
  folder: string,
  id: string,
  name: string,
  args: Record<string, unknown>,
  help: () => string,
  home?: string,
  prepared?: PastScan,
) {
  function fail(message: string) {
    console.error(message);
    process.exitCode = 1;
  }
  if (isPast(name)) {
    const { record } = await localRecord(folder, home);
    if (!record) return fail(recordPathError);
    const result = await past(
      name,
      args,
      { ...process.env, GROVEMEMORY_DIR: record },
      id,
      undefined,
      prepared,
      (error) =>
        error instanceof SessionError ? error.recovery : "Could not read session history.",
    );
    const text = result.content[0]!.text;
    if (result.isError) return fail(text + "\n" + help());
    console.log(text);
    return;
  }

  if (await isSearchOnly(folder)) {
    console.log(decisionsOff);
    return;
  }
  const address = override ?? (await setting(folder, "server"));
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "grovememory-session", version: "1" });
  let unreachable: string | undefined;
  let closeLocal: (() => Promise<void>) | undefined;
  let key: string | undefined;
  let recovery: string | undefined;
  let blocked: string | undefined;
  try {
    if (address) {
      const url = new URL("/mcp", address);
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error();
      key = await readSecret(folder, "session-key").catch(() => undefined);
      if (!key) {
        console.error(
          "GroveMemory needs a readable, owner-only session-key in the settings folder.",
        );
        process.exitCode = 1;
        return;
      }
      if (typeof args.project === "string" && args.project !== "*") {
        const project = projectName(args.project);
        if (project) args.project = (await openProjects(process.env))(project);
      }
      const { StreamableHTTPClientTransport } = await import(
        "@modelcontextprotocol/sdk/client/streamableHttp.js"
      );
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          async fetch(input, init) {
            try {
              return await fetch(input, init);
            } catch (error) {
              unreachable = connectionFailure(error) ? url.hostname : undefined;
              throw error;
            }
          },
          requestInit: {
            headers: { "GroveMemory-Session": id, Authorization: `Bearer ${key}` },
            redirect: "error",
          },
        }),
      );
    } else {
      const { record, fromSettings } = await localRecord(folder, home);
      if (
        !record ||
        (fromSettings &&
          !(await stat(record).then(
            (info) => info.isDirectory(),
            () => false,
          )))
      ) {
        console.error(
          "GroveMemory needs a server address (server) or a local record folder (record-dir) in settings.",
        );
        process.exitCode = 1;
        return;
      }
      const index =
        process.env.GROVEMEMORY_INDEX_DIR ??
        ((await setting(folder, "index-dir")) || (home ? join(home, "index") : ""));
      const target = name === "search_memory" ? index : name === "add_note" ? record : "";
      if (target && isAbsolute(target) && !(await writable(target))) return fail(outside(target));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        GROVEMEMORY_DIR: record,
        GROVEMEMORY_INDEX_DIR: index,
      };
      const usage = process.env.GROVEMEMORY_USAGE_DIR;
      if (usage && !(await writable(join(usage, "events")))) env.GROVEMEMORY_USAGE_DIR = "";
      // The agent reads what is printed here. What a library remarks on the machine is no answer.
      console.warn = () => {};
      const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
      const [caller, server] = InMemoryTransport.createLinkedPair();
      const { serveLocal } = await import("./stdio.ts");
      closeLocal = await serveLocal(server, env, (error) => {
        // A setup error can wrap a folder the sandbox blocks.
        blocked = error instanceof SessionError ? undefined : writeFailure(error, target || folder);
        recovery =
          error instanceof SessionError
            ? error.recovery
            : (blocked ?? (error instanceof SetupError ? error.message : undefined));
        return recovery;
      });
      await client.connect(caller);
    }
    // A cold local search downloads the models and indexes the record before answering.
    const result = await client.callTool(
      { name, arguments: args },
      undefined,
      address ? undefined : { timeout: 60 * 60 * 1000 },
    );
    // The arguments were fine, so help with them would only hide what to do.
    if (result.isError && blocked) return fail(blocked);
    if (result.isError) return fail((recovery ?? "GroveMemory refused the call.") + "\n" + help());
    const content = result.content as { text: string }[];
    const answer = content.map((part) => part.text).join("\n");
    if (key && answer.includes(key)) throw new Error();
    console.log(answer);
  } catch (error) {
    if (!unreachable) throw error;
    fail(outside(unreachable));
  } finally {
    await client.close();
    await closeLocal?.();
  }
}

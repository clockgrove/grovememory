/** One tool call from a connected session. Never take the session id from an argument. */
import { isSearchOnly, decisionsOff } from "./search-only.ts";
import { shellAgent, shellSession as session } from "./agents.ts";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isPast, pastInputs } from "./past-tools.ts";
import { past } from "./past.ts";
import { toolInputs } from "./mcp.ts";
import { outside, writable, writeFailure } from "./sandbox.ts";
import { serveLocal } from "./stdio.ts";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { isConnected, isOff, switches } from "./connect.ts";
import { projectName } from "./items.ts";
import { openProjects } from "./open.ts";
import { readSecret } from "./models.ts";
import { sessionHelp, toolCommand } from "./session-help.ts";

const { GROVEMEMORY_CONFIG_DIR: settings, GROVEMEMORY_SERVER: override } = process.env;

async function setting(folder: string, name: string) {
  try {
    return (await readFile(join(folder, name), "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}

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

async function call(folder: string, id: string, given: string[], home?: string) {
  const [name, json = "{}", ...extra] = given;
  function fail(message: string) {
    console.error(message);
    process.exitCode = 1;
  }
  if (!name) return fail(sessionHelp(folder, await isSearchOnly(folder)));
  const inputs = { ...toolInputs(), ...pastInputs };
  const tool = JSON.stringify(name);
  if (!Object.hasOwn(inputs, name)) return fail(`Unknown GroveMemory tool ${tool}.`);
  if (extra.length) return fail(`Give ${tool} only one JSON argument, in quotes.`);
  let args;
  try {
    args = JSON.parse(json);
  } catch {
    return fail(`Invalid JSON argument for ${tool}.`);
  }
  if (!args || typeof args !== "object" || Array.isArray(args))
    return fail(`Give ${tool} a JSON object as its argument.`);
  if (name === "add_note") args.session = id;
  const checked = inputs[name as keyof typeof inputs].safeParse(args);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    if (!issue) return fail(`Invalid arguments for ${tool}.`);
    const field = issue.path[0];
    return fail(
      `Invalid argument${field ? " " + String(field) : ""} for ${tool}. ${issue.message}`,
    );
  }

  if (isPast(name)) {
    const record =
      process.env.GROVEMEMORY_DIR ??
      ((await setting(folder, "record-dir")) || (home && join(home, "record")));
    if (!record || !isAbsolute(record))
      return fail("Set the local record-dir to an absolute path.");
    const result = await past(name, checked.data, { ...process.env, GROVEMEMORY_DIR: record }, id);
    const text = result.content[0]!.text;
    if (result.isError) return fail(text);
    console.log(text);
    return;
  }

  if (await isSearchOnly(folder)) {
    console.log(decisionsOff);
    return;
  }
  const address = override ?? (await setting(folder, "server"));
  const client = new Client({ name: "grovememory-session", version: "1" });
  let unreachable: string | undefined;
  let closeLocal: (() => Promise<void>) | undefined;
  let key: string | undefined;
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
      const saved =
        process.env.GROVEMEMORY_DIR === undefined ? await setting(folder, "record-dir") : "";
      const record = process.env.GROVEMEMORY_DIR ?? (saved || (home ? join(home, "record") : ""));
      if (
        !isAbsolute(record) ||
        (saved &&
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
      const [caller, server] = InMemoryTransport.createLinkedPair();
      closeLocal = await serveLocal(server, env, (error) => writeFailure(error, target || folder));
      await client.connect(caller);
    }
    // A cold local search downloads the models and indexes the record before answering.
    const result = await client.callTool(
      { name, arguments: args },
      undefined,
      address ? undefined : { timeout: 60 * 60 * 1000 },
    );
    const content = result.content as { text: string }[];
    const answer = content.map((part) => part.text).join("\n");
    if (key && answer.includes(key)) throw new Error();
    if (result.isError) {
      console.error(answer);
      process.exitCode = 1;
    } else console.log(answer);
  } catch (error) {
    if (!unreachable) throw error;
    fail(outside(unreachable));
  } finally {
    await client.close();
    await closeLocal?.();
  }
}

export async function runSession(args: string[], home?: string) {
  try {
    if (!settings || !session || !(await isConnected(settings, { session_id: session }))) {
      const command = settings ? toolCommand("connect", settings) : "grovememory connect";
      console.error(
        `This session is not connected to GroveMemory. Run ${command} on in ${shellAgent?.name ?? "your session"}.`,
      );
      process.exitCode = 1;
    } else if (!(await switches(settings)).allows(session) || (await isOff(settings))) {
      console.error("The person switched GroveMemory off for this session.");
      process.exitCode = 1;
    } else {
      await call(settings, session, args, home);
    }
  } catch {
    // Transport errors can include headers or a server's response.
    console.error("Could not call GroveMemory. Check the arguments, settings and key permissions.");
    process.exitCode = 1;
  }
}
if (import.meta.main) await runSession(process.argv.slice(2));

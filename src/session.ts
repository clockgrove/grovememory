/** One tool call from a connected session. Never take the session id from an argument. */
import { shellAgent, shellSession as session } from "./agents.ts";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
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

async function call(folder: string, id: string, given: string[], home?: string) {
  const [name, json = "{}", ...extra] = given;
  if (!name || extra.length) {
    console.error(sessionHelp(folder));
    process.exitCode = 1;
    return;
  }
  const args = JSON.parse(json);
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error();
  if (name === "add_note") args.session = id;

  const address = override ?? (await setting(folder, "server"));
  const client = new Client({ name: "grovememory-session", version: "1" });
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
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(import.meta.dirname, "stdio" + extname(import.meta.filename))],
          env: { ...process.env, GROVEMEMORY_DIR: record, GROVEMEMORY_INDEX_DIR: index },
          stderr: "ignore",
        }),
      );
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
  } finally {
    await client.close();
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

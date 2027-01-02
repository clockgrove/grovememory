/** One tool call from the shell. Never take the session id from an argument. */

import { antigravity } from "./antigravity.ts";
import { shellAgent, shellSession as inherited, currentSession } from "./agents.ts";
import { isConnected, isOff, switches } from "./connect.ts";
import { isSearchOnly } from "./search-only.ts";
import { isTool, sessionArguments, unknownTool } from "./session-arguments.ts";
import { isPast } from "./past-tools.ts";
import { localRecord } from "./local-settings.ts";
import { privateWrites } from "./storage.ts";
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import type { PastScan } from "./past-copy.ts";

const settings = process.env.GROVEMEMORY_CONFIG_DIR;

// The CLI loads the tool implementations afresh. Scan record metadata
// concurrently. Ready checks for intervening writes at lookup.
function prepare(record: string | undefined): (PastScan & { close(): void }) | undefined {
  if (!record || !existsSync(join(record, "holding.db"))) return;
  privateWrites();
  try {
    const reader = "prepare-past" + extname(import.meta.filename);
    const worker = new Worker(join(import.meta.dirname, reader), { workerData: record });
    const result: PastScan["result"] = new Promise((resolve) => {
      worker.once("message", resolve);
      worker.once("error", () => resolve(undefined));
      worker.once("exit", () => resolve(undefined));
    });
    return {
      record,
      result,
      save: (batch) => worker.postMessage(batch),
      close: () => worker.postMessage(undefined),
    };
  } catch {
    return;
  }
}

export async function runSession(args: string[], home?: string) {
  try {
    const openCode = process.env.OPENCODE === "1";
    const shellSession = openCode ? undefined : inherited;
    const session = openCode ? undefined : currentSession;
    const [name, ...tokens] = args;
    const piRoam = process.env.GROVEMEMORY_PI_ROAM === "1";
    const history = isPast(name ?? "");
    if (piRoam && !history) {
      console.error("Pi Roam has search only. Use past_find, past_grep, past_read or past_typed.");
      process.exitCode = 1;
      return;
    }
    if (openCode && name && !history) {
      console.error("OpenCode has search only.");
      process.exitCode = 1;
      return;
    }
    const parsed =
      name && isTool(name) ? await sessionArguments(name, tokens, session, settings) : undefined;
    if (name && !parsed) {
      console.error(unknownTool);
      process.exitCode = 1;
      return;
    }
    if (parsed && "usage" in parsed) {
      console.log(parsed.usage);
      return;
    }
    if (shellAgent?.searchOnly && name && !isPast(name)) {
      console.error(shellAgent.name + " has search only.");
      process.exitCode = 1;
      return;
    }
    const agy = shellAgent === antigravity;
    const allowed =
      settings &&
      (shellSession
        ? await isConnected(settings, { session_id: shellSession, antigravity: agy })
        : openCode || (history && (piRoam || (await isSearchOnly(settings)))));
    if (!settings || !allowed) {
      const { toolCommand } = await import("./session-help.ts");
      const command = settings ? toolCommand("connect", settings) : "grovememory connect";
      console.error(
        `This session is not connected to GroveMemory. Run ${command} on in ${shellAgent?.name ?? "your session"}.`,
      );
      process.exitCode = 1;
    } else if (
      (shellSession && !(await switches(settings)).allows(shellSession)) ||
      (await isOff(settings))
    ) {
      console.error("The person switched GroveMemory off for this session.");
      process.exitCode = 1;
    } else {
      if (!name || !parsed) {
        const { sessionHelp } = await import("./session-help.ts");
        console.error(
          sessionHelp(
            settings,
            openCode || shellAgent?.searchOnly || (await isSearchOnly(settings)),
          ),
        );
        process.exitCode = 1;
        return;
      }
      if ("error" in parsed) {
        console.error(parsed.error);
        process.exitCode = 1;
        return;
      }
      const { record } = history ? await localRecord(settings, home) : { record: undefined };
      const pending = prepare(record);
      try {
        const { call } = await import("./session-call.ts");
        await call(settings, session ?? "", name, parsed.args, parsed.help, home, pending);
      } finally {
        pending?.close();
      }
    }
  } catch {
    // Transport errors can include headers or a server's response.
    console.error("Could not call GroveMemory. Check the arguments, settings and key permissions.");
    process.exitCode = 1;
  }
}
if (import.meta.main) await runSession(process.argv.slice(2));

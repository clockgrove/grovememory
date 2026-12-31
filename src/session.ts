/** One tool call from a connected session. Never take the session id from an argument. */
import { shellAgent, shellSession as session } from "./agents.ts";
import { isConnected, isOff, switches } from "./connect.ts";
import { toolCommand } from "./session-help.ts";
import { localRecord } from "./local-settings.ts";
import { isPast } from "./past-tools.ts";
import { privateWrites } from "./storage.ts";
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import type { PreparedPast } from "./ready.ts";

const settings = process.env.GROVEMEMORY_CONFIG_DIR;

// The CLI loads the tool implementations afresh. Prepare search inputs
// concurrently, including file checks. Ready checks for intervening writes at lookup.
function prepare(record: string | undefined) {
  if (!record || !existsSync(join(record, "holding.db"))) return;
  privateWrites();
  return new Promise<PreparedPast | undefined>((resolve) => {
    const reader = "prepare-past" + extname(import.meta.filename);
    const worker = new Worker(join(import.meta.dirname, reader), { workerData: record });
    worker.once("message", resolve);
    worker.once("error", () => resolve(undefined));
    worker.once("exit", () => resolve(undefined));
  });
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
      const { record } =
        args[0] && isPast(args[0]) ? await localRecord(settings, home) : { record: undefined };
      const pending = prepare(record)?.catch(() => undefined);
      const { call } = await import("./session-call.ts");
      await call(settings, session, args, home, await pending);
    }
  } catch {
    // Transport errors can include headers or a server's response.
    console.error("Could not call GroveMemory. Check the arguments, settings and key permissions.");
    process.exitCode = 1;
  }
}
if (import.meta.main) await runSession(process.argv.slice(2));

import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseDocument } from "yaml";
import { History, type Options } from "./history.ts";
import { scanLogs, unavailableFolder } from "./logs.ts";

// biome-ignore lint/suspicious/noExplicitAny: private Copilot event payloads.
type Row = any;

async function titleOf(folder: string) {
  try {
    const doc = parseDocument(await readFile(join(folder, "workspace.yaml"), "utf8"));
    const name = doc.get("name");
    if (!doc.errors.length && typeof name === "string") return name.trim().toWellFormed();
  } catch (error) {
    if (!unavailableFolder(error)) throw error;
  }
}

/** Private, unredacted history from Copilot session-state or individual session folders. */
export async function copilotEntries(folders: string[], options: Options = {}) {
  const { files } = await scanLogs(folders);
  const history = new History();
  const parts = files
    .filter((path) => basename(path) === "events.jsonl")
    .map((path) => {
      let titled = false;
      async function observe(
        row: Row,
        project: () => Promise<string | undefined>,
        fileSession?: string,
      ) {
        const { sessionId: session, event, helper } = row;
        const { timestamp, type, data, id } = event;
        if (!titled) {
          const title = await titleOf(dirname(path));
          if (title && fileSession) history.titles.set(fileSession, title);
          titled = true;
        }
        const time = new Date(timestamp);
        if (!Number.isFinite(time.getTime())) return;
        const at = time.toISOString();
        const source = { session, at, harness: "copilot", ...(helper && { helper }) };
        const call = data.toolCallId;
        const runId = `copilot-run-${session}-${call}`;
        if (type === "tool.execution_start") {
          if (call && typeof data.toolName === "string" && data.toolName)
            history.add(
              {
                ...source,
                id: runId,
                project: await project(),
                kind: "run",
                name: data.toolName,
                input: data.arguments,
                running: true,
              },
              row,
            );
          return;
        }
        if (type === "tool.execution_complete") {
          if (call)
            history.results.set(runId, {
              at,
              failed: data.success === false,
              text: typeof data.result?.content === "string" ? data.result.content : "",
            });
          return;
        }
        const text = data.content;
        if (!id || typeof text !== "string" || !text.trim()) return;
        if (type === "user.message") {
          const peer =
            data.source === "agent" ||
            (typeof data.source === "string" && data.source.startsWith("agent-"));
          if (!peer && data.source !== undefined && data.source !== "user") return;
          if (data.isAutopilotContinuation || data.hasSubmittedTask === false) return;
          if (!peer && !helper && !data.agentAuthored) {
            if (
              row.type === "user" ||
              data.delivery !== "idle" ||
              data.clientTurnId ||
              (data.agentMode != null &&
                data.agentMode !== "plan" &&
                data.agentMode !== "autopilot")
            )
              return;
            history.unattended.add(session);
          }
        }
        const kind = type === "assistant.message" ? "said" : "message";
        history.add(
          {
            ...source,
            id: `copilot-${kind}-${id}`,
            project: await project(),
            kind,
            text,
          },
          row,
        );
      }
      return {
        path,
        start: 0,
        from: 0,
        history: { harness: "copilot" as const, fallback: history, observe },
      };
    });
  return history.read(parts, options, "copilot");
}

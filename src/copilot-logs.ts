import { createHash } from "node:crypto";

// biome-ignore lint/suspicious/noExplicitAny: only the fields used from a local JSONL row are checked.
type Row = any;

/** The displayed prompt is content. transformedContent includes instructions added by Copilot. */
export class CopilotLog {
  readonly session?: string;
  cwd?: string;

  constructor(start: Row) {
    if (
      typeof start?.sessionId !== "string" ||
      start.detachedFromSpawningParentSessionId ||
      start.parentAgentTaskId ||
      start.producer === "cli-prompt" ||
      start.interactive === false ||
      start.isInteractive === false ||
      start.nonInteractive === true
    )
      return;
    this.session = start.sessionId;
    this.cwd = start.context?.cwd;
  }

  row({ type, id, agentId, checkpoint, timestamp, data }: Row, offset: number) {
    if (!this.session || !data || agentId || checkpoint || data.parentAgentTaskId) return;
    if (type === "session.context_changed" || type === "session.resume") {
      const cwd = type === "session.resume" ? data.context?.cwd : data.cwd;
      if (typeof cwd === "string") this.cwd = cwd;
      return;
    }
    if (typeof data.content !== "string") return;
    const base = { timestamp, sessionId: this.session, cwd: this.cwd };
    const content = [{ type: "text", text: data.content }];
    if (type === "assistant.message")
      return {
        ...base,
        type: "assistant",
        message: { model: typeof data.model === "string" ? data.model : undefined, content },
      };
    if (
      type !== "user.message" ||
      (data.source !== undefined && data.source !== "user") ||
      data.isAutopilotContinuation ||
      data.hasSubmittedTask === false
    )
      return;
    const uuid = createHash("sha256")
      .update(typeof id === "string" && id ? id : `${this.session}:${offset}`)
      .digest("hex")
      .slice(0, 32);
    return {
      ...base,
      type: "user",
      uuid,
      agent: "copilot",
      pointer: `Copilot session ${this.session}, byte ${offset}`,
      origin: { kind: "human" },
      promptSource: "typed",
      message: { content },
    };
  }
}

import { createHash } from "node:crypto";

// biome-ignore lint/suspicious/noExplicitAny: only the fields used from a local JSONL row are checked.
type Row = any;

/** The displayed prompt is content. transformedContent includes instructions added by Copilot. */
export class CopilotLog {
  readonly session?: string;
  readonly initialCwd?: string;
  changedCwd?: string;
  #newRun = false;

  readonly started: number;

  readonly helper?: string;
  readonly parentSession?: string;

  constructor(start: Row, timestamp?: string, history = false) {
    this.started = Date.parse(timestamp ?? "");
    if (typeof start?.sessionId !== "string") return;
    if (start.detachedFromSpawningParentSessionId) {
      if (!history) return;
      this.helper = start.sessionId;
      if (typeof start.detachedFromSpawningParentSessionId === "string")
        this.parentSession = start.detachedFromSpawningParentSessionId;
    }
    this.session = start.sessionId;
    this.initialCwd = start.context?.cwd;
  }

  // Travel with the translated row so copied events get the same owner and cwd.
  historyRow(event: Row, offset: number) {
    const translated = this.row(event, offset);
    if (
      !this.session ||
      event.checkpoint ||
      !event.data ||
      ![
        "assistant.message",
        "user.message",
        "tool.execution_start",
        "tool.execution_complete",
      ].includes(event.type)
    )
      return translated;
    return {
      ...(this.helper ? undefined : translated),
      event,
      sessionId: this.session,
      cwd: this.changedCwd ?? this.initialCwd,
      helper: event.agentId ?? this.helper,
    };
  }

  row({ type, id, agentId, checkpoint, timestamp, data }: Row, offset: number) {
    if (!this.session || agentId || checkpoint) return;
    if (type === "assistant.turn_start") {
      const newRun = this.#newRun;
      this.#newRun = false;
      return { type, newRun };
    }
    if (!data) return;
    if (type === "session.context_changed" || type === "session.resume") {
      const cwd = type === "session.resume" ? data.context?.cwd : data.cwd;
      if (typeof cwd === "string") this.changedCwd = cwd;
      return;
    }
    if (typeof data.content !== "string") return;
    const base = { timestamp, sessionId: this.session, cwd: this.changedCwd ?? this.initialCwd };
    const content = [{ type: "text", text: data.content }];
    if (type === "assistant.message")
      return {
        ...base,
        type: "assistant",
        message: { model: typeof data.model === "string" ? data.model : undefined, content },
      };
    if (type !== "user.message") return;
    if (data.delivery !== "steering") this.#newRun = true;
    const midTurn =
      data.delivery === "queued" || data.delivery === "steering" ? data.delivery : undefined;
    const idleInteractive = data.delivery === "idle" && data.agentMode === "interactive";
    if (
      /^\/[\p{L}\p{N}_-]+$/u.test(data.content.trim()) ||
      // Ctrl+Q can omit the client ID. Only interactive mode distinguishes it from idle scripts.
      (!data.clientTurnId && !midTurn && !idleInteractive) ||
      data.agentAuthored === true ||
      (data.source !== undefined && data.source !== "user") ||
      data.isAutopilotContinuation ||
      data.hasSubmittedTask === false
    )
      return;
    return {
      ...base,
      type: "user",
      midTurn,
      // Every event has an id, which a fork keeps.
      uuid: id && createHash("sha256").update(String(id)).digest("hex").slice(0, 32),
      agent: "copilot",
      pointer: `Copilot session ${this.session}, byte ${offset}`,
      origin: { kind: "human" },
      promptSource: "typed",
      message: { content },
    };
  }
}

import { createHash } from "node:crypto";

// biome-ignore lint/suspicious/noExplicitAny: only the fields used from a local JSONL row are checked.
type Row = any;

/** Adapt one interactive rollout. User-role response items also contain instructions
 * and injected context. Only a user_message event records what the person sent. */
export class CodexLog {
  readonly session?: string;
  readonly terminal: boolean;
  cwd?: string;
  model?: string;
  /** The second in which the session began, as turns have it. */
  readonly #began: number;
  /** The turn is from the session that this one was forked from. */
  #copied = false;
  /** The time of the last message, and how many have it. */
  #last = { timestamp: undefined as unknown, count: 0 };

  constructor(meta: Row) {
    this.#began = Math.floor(Date.parse(meta?.timestamp) / 1000);
    this.terminal = meta?.source === "cli";
    if ((this.terminal || meta?.source === "vscode") && typeof meta.id === "string") {
      this.session = meta.id;
      this.cwd = meta.cwd;
    }
  }

  row({ type, timestamp, payload }: Row, offset: number) {
    if (!this.session || !payload) return;
    if (type === "turn_context") {
      if (typeof payload.cwd === "string") this.cwd = payload.cwd;
      if (typeof payload.model === "string") this.model = payload.model;
      return;
    }
    const base = { timestamp, sessionId: this.session, cwd: this.cwd };
    if (
      type === "response_item" &&
      payload.type === "message" &&
      payload.role === "assistant" &&
      Array.isArray(payload.content)
    ) {
      const text = payload.content
        .filter((block: Row) => block?.type === "output_text" && typeof block.text === "string")
        .map((block: Row) => block.text)
        .join("\n");
      return this.reply(base, text);
    }
    if (type !== "event_msg") return;
    // A fork can start with the rows of its original, written again with the time of the fork.
    if (payload.type === "task_started") this.#copied = payload.started_at < this.#began;
    if (typeof payload.message !== "string") return;
    if (payload.type === "agent_message") return this.reply(base, payload.message);
    if (payload.type !== "user_message" || this.#copied) return;
    // A rollout has no message UUID, so its session and time are its id. The words are private and
    // stay out of it. Messages of the same millisecond are counted.
    this.#last = {
      timestamp,
      count: this.#last.timestamp === timestamp ? this.#last.count + 1 : 1,
    };
    const uuid = createHash("sha256")
      .update(`${this.session}:${timestamp}:${this.#last.count}`)
      .digest("hex")
      .slice(0, 32);
    return {
      ...base,
      type: "user",
      uuid,
      agent: "codex",
      pointer: `Codex session ${this.session}, byte ${offset}`,
      origin: { kind: "human" },
      promptSource: this.terminal ? "typed" : undefined,
      message: { content: [{ type: "text", text: payload.message }] },
    };
  }

  private reply(base: object, text: string) {
    return {
      ...base,
      type: "assistant",
      message: { model: this.model, content: [{ type: "text", text }] },
    };
  }
}

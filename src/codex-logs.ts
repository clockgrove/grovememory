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

  constructor(meta: Row) {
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
    if (type !== "event_msg" || typeof payload.message !== "string") return;
    if (payload.type === "agent_message") return this.reply(base, payload.message);
    if (payload.type !== "user_message") return;
    // A rollout has no message UUID. Byte offsets are stable under append, even for
    // identical prompts in the same millisecond.
    const uuid = createHash("sha256")
      .update(`${this.session}:${offset}`)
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

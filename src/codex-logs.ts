import { createHash } from "node:crypto";

// biome-ignore lint/suspicious/noExplicitAny: only the fields used from a local JSONL row are checked.
type Row = any;

function textOf(item: Row, type: string, separator = ""): string | undefined {
  if (!Array.isArray(item?.content)) return;
  const blocks = item.content.filter(
    (block: Row) => block?.type === type && typeof block.text === "string",
  );
  if (blocks.length) return blocks.map((block: Row) => block.text).join(separator);
}

const initOpening =
  "Generate a file named AGENTS.md that serves as a contributor guide for this repository.";

/** A recognized prompt can have images alone. Never use user-role response items,
 * which also carry injected instructions. */
export function codexPrompt(payload: Row) {
  if (payload?.type === "user_message" && typeof payload.message === "string")
    return { text: payload.message, id: undefined };
  const item = payload?.item;
  if (
    payload?.type !== "item_completed" ||
    item?.type !== "UserMessage" ||
    typeof item.id !== "string" ||
    !item.id ||
    !Array.isArray(item.content)
  )
    return;
  const text = textOf(item, "text");
  if (
    text !== undefined ||
    item.content.some((block: Row) => block?.type === "image" || block?.type === "local_image")
  )
    return { text: text ?? "", id: item.id as string };
}

function customReview(payload: Row) {
  const item = payload.item;
  if (
    payload.type === "item_completed" &&
    item?.type === "EnteredReviewMode" &&
    typeof item.id === "string" &&
    item.id &&
    item.target?.type === "custom" &&
    typeof item.target.instructions === "string"
  )
    return { id: item.id as string, text: item.target.instructions as string };
}

/** Adapt one interactive rollout. */
export class CodexLog {
  readonly session?: string;
  readonly terminal: boolean;
  cwd?: string;
  model?: string;
  readonly #began: number;
  #copied = false;
  #automated = false;
  readonly history?: { rollout: string; end: number };

  get lastReply() {
    return this.#reply;
  }
  #turn = 0;
  #last = { timestamp: undefined as unknown, count: 0 };
  #reply: { at: string; text: string; model: string | undefined } | undefined;
  #items = false;

  constructor(meta: Row) {
    this.#began = Math.floor(Date.parse(meta?.timestamp) / 1000);
    this.terminal =
      meta?.source === "cli" ||
      meta?.originator === "codex_cli_rs" ||
      meta?.originator === "codex-tui";
    if (
      (meta?.source === "cli" || meta?.source === "vscode") &&
      typeof meta.id === "string" &&
      meta.originator !== "codex_exec" &&
      (meta.thread_source == null ||
        meta.thread_source === "user" ||
        meta.thread_source === "tui_side_chat")
    ) {
      this.session = meta.id;
      const base = meta.history_base;
      if (
        typeof base?.thread_id === "string" &&
        Number.isSafeInteger(base.end_byte_offset) &&
        base.end_byte_offset > 0
      )
        this.history = { rollout: base.thread_id, end: base.end_byte_offset };
      this.cwd = meta.cwd;
    }
  }

  row(
    { type, timestamp, payload }: Row,
    offset: number,
    allows?: (session: string, at: number) => boolean,
  ) {
    if (!this.session || !payload) return;
    if (type === "turn_context") {
      if (typeof payload.cwd === "string") this.cwd = payload.cwd;
      if (typeof payload.model === "string") this.model = payload.model;
      return;
    }
    if (type === "event_msg" && payload.type === "task_started") {
      this.#turn++;
      const trigger = payload.turn_attribution?.turn_trigger;
      // Older forks re-stamp copied rows but retain the original turn's start.
      // A person can steer a goal or submit a queued message.
      this.#copied = payload.started_at < this.#began;
      this.#automated =
        trigger != null && trigger !== "user" && trigger !== "goal" && trigger !== "queue";
      return;
    }
    // Disabled exchanges must neither contribute text nor consume the last allowed reply.
    const session = this.session;
    const allowed = () => !allows || allows(session, Date.parse(timestamp));
    if (type === "response_item" && payload.type === "message" && payload.role === "assistant") {
      if (allowed()) this.reply(timestamp, textOf(payload, "output_text", "\n"));
      return;
    }
    if (type !== "event_msg") return;
    if (payload.type === "agent_message" && typeof payload.message === "string" && allowed())
      return this.reply(timestamp, payload.message);
    if (payload.type === "item_completed" && payload.item?.type === "AgentMessage" && allowed())
      return this.reply(timestamp, textOf(payload.item, "Text"), true);
    // Review entry precedes task_started, so the trigger still belongs to the previous turn.
    const review = customReview(payload);
    if (!review && this.#automated && !this.#copied) return;
    const prompt = review ?? codexPrompt(payload);
    if (!prompt) return;
    if (this.#copied) {
      if (allowed()) {
        this.#reply = undefined;
        this.#items = false;
      }
      return;
    }
    // Migration numbers items from one in each rollout and replaces the old events.
    const migrated = prompt.id && /^item-\d+$/.test(prompt.id);
    const legacyId = !prompt.id || migrated ? this.legacyId(this.session, timestamp) : undefined;
    if (!allowed()) return;
    const skipped =
      (prompt.id && payload.thread_id != null && payload.thread_id !== session) ||
      (!review && prompt.text.startsWith(initOpening));
    const reply = this.#reply;
    // Consecutive legacy prompts answer the same last reply.
    if (prompt.id || skipped) this.#reply = undefined;
    this.#items = false;
    if (skipped) return;
    return {
      timestamp,
      sessionId: this.session,
      cwd: this.cwd,
      reply,
      turn: this.#turn,
      legacy: !prompt.id,
      type: "user",
      uuid: migrated ? `${this.session}-${prompt.id}` : (prompt.id ?? legacyId),
      legacyId: migrated ? legacyId : undefined,
      agent: "codex",
      pointer: `Codex session ${this.session}, byte ${offset}`,
      origin: { kind: "human" },
      promptSource: this.terminal ? "typed" : undefined,
      message: { content: [{ type: "text", text: prompt.text }] },
    };
  }

  private legacyId(session: string, timestamp: string) {
    this.#last = {
      timestamp,
      count: this.#last.timestamp === timestamp ? this.#last.count + 1 : 1,
    };
    return createHash("sha256")
      .update(`${session}:${timestamp}:${this.#last.count}`)
      .digest("hex")
      .slice(0, 32);
  }

  private reply(at: string, text?: string, item = false) {
    if (!text?.trim() || (this.#items && !item)) return;
    // The same answer can also appear as a response item or a legacy event.
    const previous = this.#items ? this.#reply?.text : undefined;
    this.#items = item;
    this.#reply = {
      at,
      text: previous ? previous + "\n" + text.trim() : text.trim(),
      model: this.model,
    };
  }
}

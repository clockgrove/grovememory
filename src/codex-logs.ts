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
  readonly t3: boolean;
  #userTurn = false;
  #automated = false;
  #review: { text: string; turn: number; copied: boolean; legacyIds: string[] } | undefined;
  readonly forkedFrom?: string;
  readonly history?: { rollout: string; end: number };

  get lastReply() {
    return this.#reply;
  }
  #turn = 0;
  #last = { timestamp: undefined as unknown, count: 0 };
  #reply:
    | {
        sourceSession?: string;
        earliest?: number;
        projects?: string[];
        at: string;
        text: string;
        model: string | undefined;
      }
    | undefined;
  #items = false;

  readonly helper?: string;
  readonly parentSession?: string;
  readonly unattended?: boolean;
  get copied() {
    return this.#copied;
  }

  constructor(meta: Row, history = false) {
    this.t3 = meta?.originator === "T3 Code";
    this.#began = Math.floor(Date.parse(meta?.timestamp) / 1000);
    this.terminal =
      meta?.source === "cli" ||
      meta?.originator === "codex_cli_rs" ||
      meta?.originator === "codex-tui";
    if (history && typeof meta?.id === "string") {
      if (meta.source?.subagent != null || meta.thread_source === "subagent") {
        this.helper = meta.id;
        const parent = meta.source?.subagent?.thread_spawn?.parent_thread_id;
        if (typeof parent === "string" && parent) this.parentSession = parent;
      } else if (meta.source === "exec" || meta.originator === "codex_exec") this.unattended = true;
    }
    if (
      this.helper ||
      this.unattended ||
      ((meta?.source === "cli" || meta?.source === "vscode") &&
        typeof meta.id === "string" &&
        meta.originator !== "codex_exec" &&
        (meta.thread_source == null ||
          meta.thread_source === "user" ||
          meta.thread_source === "tui_side_chat"))
    ) {
      this.session = meta.id;
      if (typeof meta.forked_from_id === "string") this.forkedFrom = meta.forked_from_id;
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
    projects?: string[],
    sourceSession?: string,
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
      this.#userTurn = trigger === "user";
      // Older forks re-stamp copied rows but retain the original turn's start.
      // A person can steer a goal or submit a queued message.
      this.#copied = payload.started_at < this.#began;
      if (this.#review) {
        // The reader still holds the entry until the next prompt or end of file.
        if (this.#review.turn === this.#turn) this.#review.copied = this.#copied;
        else this.#review = undefined;
      }
      this.#automated =
        trigger != null && trigger !== "user" && trigger !== "goal" && trigger !== "queue";
      return;
    }
    // Disabled exchanges must neither contribute text nor consume the last allowed reply.
    const session = this.session;
    const allowed = () => !allows || allows(session, Date.parse(timestamp));
    if (type === "response_item" && payload.type === "message" && payload.role === "assistant") {
      if (allowed())
        this.reply(timestamp, textOf(payload, "output_text", "\n"), false, projects, sourceSession);
      return;
    }
    if (type !== "event_msg") return;
    if (payload.type === "agent_message" && typeof payload.message === "string" && allowed())
      return this.reply(timestamp, payload.message, false, projects, sourceSession);
    if (payload.type === "item_completed" && payload.item?.type === "AgentMessage" && allowed())
      return this.reply(timestamp, textOf(payload.item, "Text"), true, projects, sourceSession);
    // Review entry precedes task_started, so both turn flags still belong to the previous turn.
    const review = customReview(payload);
    const prompt = review ?? codexPrompt(payload);
    if (!prompt) return;
    // Migration can put several copies of the review instructions in the original thread.
    const repeated = !review && prompt.id && this.#review?.text === prompt.text;
    if (!repeated)
      this.#review = review
        ? { text: review.text, turn: this.#turn + 1, copied: false, legacyIds: [] }
        : undefined;
    if (!this.t3 && !review && this.#automated && !this.#copied && !this.helper && !this.unattended)
      return;
    if (!review && this.#copied) {
      if (allowed()) {
        this.#reply = undefined;
        this.#items = false;
      }
      return;
    }
    // Migration numbers items from one in each rollout and replaces the old events.
    const migrated = prompt.id && /^item-\d+$/.test(prompt.id);
    // Only UserMessage copies correspond to older user_message events.
    const legacyId =
      !review && (!prompt.id || migrated) ? this.legacyId(session, timestamp) : undefined;
    const uuid = migrated ? `${session}-${prompt.id}` : (prompt.id ?? legacyId);
    if (!allowed()) return;
    // The feeder may already know a copy from before or after migration.
    if (repeated && legacyId && uuid) this.#review?.legacyIds.push(legacyId, uuid);
    const skipped =
      repeated ||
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
      review: this.#review,
      turn: this.#turn,
      legacy: !prompt.id,
      type: "user",
      uuid,
      legacyIds: this.#review?.legacyIds ?? (migrated && legacyId ? [legacyId] : undefined),
      agent: "codex",
      ...(this.t3 && { userTurn: this.#userTurn }),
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

  private reply(
    at: string,
    text?: string,
    item = false,
    projects?: string[],
    sourceSession?: string,
  ) {
    if (!text?.trim() || (this.#items && !item)) return;
    this.#review = undefined;
    // The same answer can also appear as a response item or a legacy event.
    const previous = this.#items ? this.#reply?.text : undefined;
    if (previous && this.#reply?.projects)
      projects = [...new Set([...this.#reply.projects, ...(projects ?? [])])];
    const earliest =
      previous && this.#reply
        ? Math.min(this.#reply.earliest ?? Date.parse(this.#reply.at), Date.parse(at))
        : undefined;
    this.#items = item;
    if (sourceSession === this.session) sourceSession = undefined;
    if (previous && this.#reply?.sourceSession) sourceSession = this.#reply.sourceSession;
    this.#reply = {
      ...(sourceSession && { sourceSession }),
      ...(earliest !== undefined && Number.isFinite(earliest) && { earliest }),
      ...(projects && { projects }),
      at,
      text: previous ? previous + "\n" + text.trim() : text.trim(),
      model: this.model,
    };
  }
}

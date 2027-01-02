/**
 * A hook for Antigravity CLI, Claude Code, Codex and Copilot: `node src/hook.ts [--without-terminal] [<folder of logs>...]`, with
 * GROVEMEMORY_CONFIG_DIR set. It tells a connected session what the person sent to their other
 * sessions since it last looked, and at its start, with GROVEMEMORY_DIR set, what holds.
 *
 * What was typed is read from the logs, so it waits for no model. Private values with a known shape
 * and the owner's `remove.txt` are taken out here. Names are not: that takes a model.
 *
 * `looks/<session>.json` in the settings' folder says how far into each log a session has been told.
 * No text is in it.
 *
 * It runs for every event of every session, so all that is big is loaded only once it is needed.
 */
import { antigravityHelp, antigravityInput, antigravityInstructions } from "./antigravity.ts";
import { afterTools, copilotEvents } from "./agents.ts";
import { notMine } from "./not-mine.ts";
import { bySaidAt } from "./order.ts";
import { draftOf } from "./whole-file.ts";
import "./network.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connectionMode, connection, isOff, switches } from "./connect.ts";
import { isSessionId } from "./ids.ts";
import { kindOf, SetupError } from "./failure.ts";
import type { Holding, List } from "./holding.ts";
import type { LogOptions, NewMessage } from "./logs.ts";
import type { Redactor } from "./redact.ts";
import type { Judge, RELEVANCE } from "./relevance.ts";
import { replyEnd } from "./reply-end.ts";
import { sessionHelp } from "./session-help.ts";
import { DaySpending } from "./spending.ts";

import type { Context } from "./comparison.ts";
import type { NewEvent, Omission, Draw, Usage } from "./usage.ts";

export { isOff };

/** What each agent gives a hook, as far as it is used here. */
export interface HookInput {
  session_id: string;
  hook_event_name: string;
  copilot?: boolean;
  antigravity?: boolean;
  prompt?: string;
  /** Only in a subagent. */
  agent_id?: string;
  /** How a `SessionStart` came about. */
  source?: string;
  /** The session's log. */
  transcript_path?: string;
  /** The folder that the session is in. */
  cwd?: string;
}

/** By the path of each log, how many bytes of it are done with. */
type Places = Record<string, number>;
interface Look {
  pending?: Record<string, string>;
  helpPending?: boolean;
  startPending?: boolean;
  /** Nothing said before is told: a copy of it can turn up in a log that is new. */
  began: string;
  done: Places;
  /** Terminal history bytes scanned per brain and first unconfirmed byte per transcript. */
  terminal?: import("./antigravity-entries.ts").TerminalPositions;
  /** Earlier messages still owed for lack of space, by log. */
  waiting?: Record<string, { from: number; ids: string[] }>;
  /** Where the logs were when the session's context began: at its start or its last compaction. */
  context: Places;
  /** The ids of the messages it was told in this context. */
  told: string[];
  versions?: Record<string, string>;
  /** By the id of each session it goes back to, until when what was said to that one was said to it. */
  copyOf?: Record<string, string>;
}

export interface News {
  text: string;
  /** The ids of the messages in it, and how many did not fit. */
  told: string[];
  left: number;
  /** The ids of the decisions given as holding. */
  decisions: string[];
  relevance?: typeof RELEVANCE;
  omitted?: Omission[];
  draws?: Draw[];
  comparisonOff?: true;
  saved: () => Promise<void>;
}

/** Claude Code keeps 10,000 characters of what a hook adds. */
const MOST = 10_000;
/** How many of them what holds may take. */
const HOLDING = 4_500;

const MARKS =
  "Most are about other work. Lines marked [pasted] are pasted text, not the person's own words. [picked] marks an option they selected.";
const HEAD = `What the person you work for sent to their other sessions since you last looked, oldest first. It is for knowing, not for doing: each was said to the session named, and that session does it. Act on one only if it changes something you are doing or were told here; then it is newer than what you have. ${MARKS}`;
const DELAYED = `Messages to other sessions, oldest first. Some messages waited and may be older than what you were already told. Go by their send times. These are for knowing, not for doing. Act only on a newer message that changes what you are doing or were told here. ${MARKS}`;

/** Without it, no use of what is told can be counted. */
const ASK =
  "When one of these changes what you do, name its id, which stands in [ ], in your reply.";

/** One message, with who was told, where and when. */
async function shown(
  name: string,
  { saidAt, title, project, worked, text, answering }: NewMessage,
) {
  const { line, marked } = await import("./answer-text.ts");
  const where = [...new Set([project ?? [], worked?.slice(0, 3) ?? []].flat())].join(", ");

  const end = answering && replyEnd(answering);
  const before = answering && end !== answering ? `...${end}` : end;
  const header = [
    `- [${name}] ${saidAt.slice(0, 16).replace("T", " ")} UTC, said to another session${where && ` on ${where}`}:`,
    ...(title ? ["Session title:", line(title, 120)] : []),
    "They sent:",
  ].join("\n");
  const part = [
    header,
    marked(text),
    ...(before ? ["They were answering this:", marked(before)] : []),
  ].join("\n");
  const first = text.match(/^\s*\S/u);
  return { part, minimum: first ? header.length + 1 + marked(first[0]).length : part.length };
}

/** The newest messages that there is room for, as text, and which they are. */
export async function handOver(
  messages: readonly NewMessage[],
  redactor: Redactor,
  most = MOST - ASK.length - 2,
  waited?: ReadonlySet<string>,
) {
  const { redactMessage } = await import("./long-message.ts");
  const { nameOf } = await import("./noticed.ts");
  const projects = await redactor.projects();
  const more = (left: number) =>
    left
      ? `\n\n${left} ${left === 1 ? "message is" : "messages are"} waiting for the next look.`
      : "";
  const parts: string[] = [];
  const told: NewMessage[] = [];
  let room = most - Math.max(HEAD.length, DELAYED.length) - more(messages.length).length;
  let newest: Awaited<ReturnType<typeof shown>> | undefined;
  for (const message of messages.toReversed()) {
    const { id, title = "", answering = "" } = message;
    const [words = "", name, before] = await redactMessage(
      message,
      [message.text, title, answering],
      (fields, formats) => redactor.redact(fields, { readNames: false, formats }),
    );
    const rendered = await shown(nameOf(id), {
      ...message,
      project: message.project && projects(message.project),
      worked: message.worked?.map((one) => projects(one)),
      text: words,
      title: name,
      answering: before,
    });
    newest ??= rendered;
    const { part } = rendered;
    if (part.length + 2 > room) continue;
    room -= part.length + 2;
    parts.unshift(part);
    told.unshift(message);
  }
  // Even a message longer than a whole look must eventually get through.
  const latest = messages.at(-1);
  if (!parts.length && latest && newest && room - 3 >= newest.minimum) {
    parts.push(newest.part.slice(0, room - 3).toWellFormed() + "…");
    told.push(latest);
  }
  const head = told.some(({ id }) => waited?.has(id)) ? DELAYED : HEAD;
  return { text: `${[head, ...parts].join("\n\n")}${more(messages.length - told.length)}`, told };
}

const sizesOf = async (files: string[]): Promise<Places> =>
  Object.fromEntries(
    await Promise.all(files.map(async (path) => [path, (await stat(path)).size] as const)),
  );

type LookOptions = Pick<LogOptions, "withoutTerminal"> & {
  compare?: () => Promise<Usage | undefined>;
  instructions?: string;
  automatic?: boolean;
  /** What holds, or undefined when there is no record to read. */
  openHolding?: () => Promise<Holding | undefined>;
  /** The ids of what was erased. The logs still have it. */
  erased?: () => Promise<string[]>;
  judge?: Judge;
  did?: NewEvent[];
  failed?: (error: unknown) => void;
  skipped?: () => void;
};

async function lookOf(folder: string, of: string): Promise<Look | undefined> {
  if (!isSessionId(of)) return undefined;
  try {
    return JSON.parse(await readFile(join(folder, `${of}.json`), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/**
 * What to tell the session, or undefined when there is nothing. At its start, and at the first look
 * for it, that is what holds, and from then on what is new. Its first look marks where the logs are,
 * and that of a copied session goes on from its original's. With `deliver`, hold the session lock
 * until delivery and saving finish. Without it, call `saved` once the text has been given.
 */
export async function look(
  input: HookInput,
  folders: string[],
  settings: string,
  redactor: () => Promise<Redactor>,
  options: LookOptions = {},
  deliver?: (news: Omit<News, "saved">) => Promise<void>,
): Promise<News | undefined> {
  const session = input.session_id;
  if (input.agent_id || !isSessionId(session)) return undefined;
  const folder = join(settings, "looks");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // As for the feeder, even a killed process releases its lock.
  const lock = new DatabaseSync(join(folder, `${session}.lock`));
  try {
    const until = performance.now() + LONGEST;
    let contextOnly = false;
    let beforeCompaction: Set<string> | undefined;
    for (;;) {
      try {
        lock.exec("BEGIN EXCLUSIVE");
        break;
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) throw error;
        if (afterTools(input.hook_event_name) && input.source === undefined) return undefined;
        if (performance.now() >= until) {
          contextOnly = true;
          break;
        }
        // Compaction replays the old context, but not news delivered while this start waits.
        if (input.source === "compact" && !beforeCompaction)
          beforeCompaction = new Set((await lookOf(folder, session))?.told);
        await delay(25);
      }
    }
    const news = await prepare(
      input,
      folders,
      settings,
      redactor,
      options,
      contextOnly,
      beforeCompaction,
    );
    if (news && deliver) {
      await deliver(news);
      await news.saved();
    }
    return news;
  } finally {
    lock.close();
  }
}

async function prepare(
  {
    session_id: session,
    antigravity,
    copilot,
    source,
    cwd,
    hook_event_name,
    prompt,
    transcript_path,
  }: HookInput,
  folders: string[],
  settings: string,
  redactor: () => Promise<Redactor>,
  {
    openHolding = async () => undefined,
    erased = async () => [],
    compare,
    instructions = "",
    automatic,
    judge,
    did = [],
    failed = () => {},
    skipped = () => {},
    ...options
  }: LookOptions,
  contextOnly: boolean,
  beforeCompaction?: Set<string>,
): Promise<News | undefined> {
  const { allows } = await switches(settings);
  const scripted = await notMine(settings);
  const { Known, copyIn, parentLog, messagesAfter, pastes, projectsOf, scanLogs } = await import(
    "./logs.ts"
  );
  const folder = join(settings, "looks");
  const file = join(folder, `${session}.json`);
  const write = async (next: Look) => {
    if (contextOnly) return async () => {};
    return (await draftOf(file, JSON.stringify(next), { deferred: true })).replace;
  };

  let last = await lookOf(folder, session);
  const deferStart =
    copilot && (hook_event_name === "SessionStart" || hook_event_name === "PreCompact");
  if (copilot && afterTools(hook_event_name) && !last && !automatic) return undefined;
  if (last?.startPending && !deferStart) source = "startup";
  if (!allows(session)) {
    skipped();
    // A first look already owes instructions. Leave copy discovery until the session is on.
    if (last && deferStart) await (await write({ ...last, startPending: true, versions: {} }))();
    else if (last && source !== undefined) await (await write({ ...last, helpPending: true }))();
    return undefined;
  }
  const { files, complete } = await scanLogs({ roots: folders });
  const sizes = await sizesOf(files);
  const own = Object.keys(sizes).find((path) =>
    copilot
      ? path.endsWith(join("/", session, "events.jsonl"))
      : path === transcript_path || basename(path) === `${session}.jsonl`,
  );
  const help = !last || last.helpPending || source !== undefined ? instructions : "";
  const isStart = !last || source !== undefined;
  // Bound the shared part at each fork, even when the parent never ran the hook.
  const origin = antigravity ? transcript_path : own;
  if (isStart && origin && !last?.copyOf) {
    let copy = await copyIn(origin);
    const ancestors = new Map<string, string>();
    let cutoff = copy?.until;
    while (
      copy &&
      cutoff &&
      copy.of !== session &&
      !ancestors.has(copy.of) &&
      isSessionId(copy.of)
    ) {
      if (copy.until < cutoff) cutoff = copy.until;
      ancestors.set(copy.of, cutoff);
      const before = !last ? await lookOf(folder, copy.of) : undefined;
      if (before) last = { ...before, pending: undefined };
      if (before?.copyOf) {
        for (const [id, until] of Object.entries(before.copyOf))
          ancestors.set(id, until < cutoff ? until : cutoff);
        break;
      }
      const parent = copy.of;
      const path = await parentLog(origin, parent, Object.keys(sizes));
      copy = path && Object.hasOwn(sizes, path) ? await copyIn(path) : undefined;
    }
    if (ancestors.size) {
      last ??= { began: new Date().toISOString(), done: sizes, context: sizes, told: [] };
      last.copyOf = Object.fromEntries(ancestors);
    }
  }
  last ??= { began: new Date().toISOString(), done: sizes, context: sizes, told: [] };
  // Keep the start cursor for news arriving before Copilot accepts context.
  if (deferStart) {
    const versions = hook_event_name === "SessionStart" && last.copyOf ? last.versions : {};
    await (await write({ ...last, startPending: true, versions }))();
    return undefined;
  }
  // What comes in the meantime is told once it is on again.
  if (await isOff(settings)) {
    skipped();
    await (await write({ ...last, helpPending: true }))();
    return undefined;
  }

  // What it was told may be gone with the context that was compacted, so it is told again.
  const compacted = source === "compact";
  const { done, told } =
    compacted && !antigravity
      ? {
          done: last.context,
          told: beforeCompaction ? last.told.filter((id) => !beforeCompaction.has(id)) : [],
        }
      : last;
  const positions = complete ? sizes : { ...done, ...sizes };
  const context = compacted ? positions : last.context;

  const known = new Set(told);
  const { began, copyOf = {} } = last;
  const line = new Map(Object.entries(copyOf));
  line.set(session, "9999-12-31T23:59:59.999Z");
  const isNews = ({ id, session: to, saidAt }: NewMessage) =>
    to !== session && saidAt >= began && saidAt > (copyOf[to] ?? "") && !known.has(id);
  const found = new Map<string, NewMessage>();
  const origins = new Map<string, { path: string; from: number }>();
  const waited = new Set<string>();
  const waiting: NonNullable<Look["waiting"]> = {};
  if (!complete) {
    for (const [path, backlog] of Object.entries(last.waiting ?? {}))
      if (!Object.hasOwn(sizes, path)) waiting[path] = backlog;
  }
  const logs = new Known();
  let terminal: import("./antigravity-entries.ts").TerminalLook | undefined;
  for (const [path, size] of Object.entries(contextOnly ? {} : sizes)) {
    if (antigravity && path === own) continue;
    let from = done[path] ?? 0;
    if (
      !options.withoutTerminal &&
      basename(path) === "transcript_full.jsonl" &&
      (size > from || last.terminal?.retry[path] !== undefined)
    ) {
      terminal ??= new (await import("./antigravity-entries.ts")).TerminalLook(last.terminal);
      from = await terminal.from(path, from);
      // Only Antigravity retains told IDs across compactions. Other sessions
      // must keep terminal retries inside the context they can replay.
      if (!antigravity) from = Math.max(from, last.context[path] ?? 0);
    }
    const backlog = last.waiting?.[path];
    const read = async (offset: number, owed?: Set<string>) => {
      for (const message of await messagesAfter(
        path,
        offset,
        {
          ...options,
          allows,
          notMine: scripted,
          known: logs,
        },
        (end, retry) => {
          if (owed || (options.withoutTerminal && basename(path) === "transcript_full.jsonl"))
            return;
          positions[path] = Math.min(size, end);
          if (retry !== undefined) terminal?.retry(path, retry);
        },
      )) {
        if ((owed && !owed.has(message.id)) || !isNews(message)) continue;
        if (owed) waited.add(message.id);
        found.set(message.id, message);
        origins.set(message.id, { path, from: offset });
      }
    };
    // Read only the owed IDs from before the cursor. Other omissions may be intentional.
    if (backlog && backlog.from < from) await read(backlog.from, new Set(backlog.ids));
    if (size > from) await read(from);
  }
  // Copilot forks repeat the original event IDs under the fork's session ID.
  if (copilot && own && [...found.values()].some((message) => message.agent === "copilot")) {
    for (const { id } of await messagesAfter(own, 0, options)) found.delete(id);
  }
  if (found.size) for (const id of await erased()) found.delete(id);
  let messages = [...found.values()].sort(bySaidAt);

  const versions = compacted ? {} : (last.versions ?? {});
  let relevance: typeof RELEVANCE | undefined;
  let holds: List = { text: "", decisions: [] };
  /** Leaves out what the record has as settling nothing that counts now. */
  const onlyWhatMatters = ({ matters }: Holding) => {
    messages = messages.filter(({ id }) => matters(id));
  };
  // Share the same open and its timeout with the fallback for a long absence.
  let opening: Promise<Holding | undefined> | undefined;
  const currentHolding = () => (opening ??= openHolding());
  const holding = isStart ? await currentHolding() : undefined;
  if (holding) {
    holds = await holding.list(
      await projectsOf(own, cwd, allows, scripted),
      HOLDING,
      versions,
      line,
    );
    onlyWhatMatters(holding);
  }
  if (hook_event_name === "UserPromptSubmit" && prompt?.trim() && !scripted(prompt)) {
    const controller = new AbortController();
    const { signal } = controller;
    const recall = async () => {
      const current = holding
        ? holds
        : await (await currentHolding())?.list(
            await projectsOf(own, cwd, allows, scripted),
            HOLDING,
            versions,
            line,
          );
      return current?.recall?.(async (lines) => {
        const day = DaySpending.forHook(settings);
        if (day.isOver()) return [];
        const [words = ""] = await (await redactor()).redact([pastes(prompt, Infinity).shorter], {
          readNames: false,
        });
        signal.throwIfAborted();
        if (judge) return judge(words, lines, signal);
        const { relevant, RELEVANCE } = await import("./relevance.ts");
        relevance = RELEVANCE;
        return relevant(words, lines, signal, day, (model, usd) => {
          if (!(usd > 0)) return;
          const at = new Date();
          const charge = {
            kind: "hook_charge" as const,
            at: at.toISOString(),
            call: randomUUID(),
            model,
            usd,
            saved: false,
          };
          did.push(charge);
          try {
            day.add(usd, at);
            charge.saved = true;
          } catch (error) {
            did.push({ kind: "failure", session, where: "hook_spending", why: kindOf(error) });
          }
        });
      }, isStart);
    };
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      controller.abort(new DOMException("Decision lookup took too long.", "TimeoutError"));
      late.reject(signal.reason);
    }, LONGEST);
    try {
      holds = (await Promise.race([recall(), late.promise])) ?? holds;
    } catch (error) {
      failed(error);
    } finally {
      clearTimeout(timer);
    }
  }
  const contextFor = (facts: NonNullable<List["comparison"]>): Context => ({
    facts,
    previous: new Set([...Object.keys(last.versions ?? {}), ...last.told]),
    copyOf,
  });
  let draws: Draw[] = [];
  const pending = { ...last.pending };
  let comparisonOff = false;
  let released: string[] = [];
  if (compare) {
    let list: List | undefined = holds;
    let release: string[] = [];
    try {
      const { pendingFor, drawsFor } = await import("./comparison.ts");
      Object.assign(pending, pendingFor(settings, session));
      if (holds.decisions.length || Object.keys(pending).length) {
        const usage = await compare();
        list = holds.comparison
          ? holds
          : await (await currentHolding())?.list(
              await projectsOf(own, cwd, allows, scripted),
              HOLDING,
              versions,
              line,
            );
        if (usage && list?.comparison && list.select) {
          const outcome = await drawsFor(
            settings,
            usage,
            session,
            holds.decisions,
            contextFor(list.comparison),
            pending,
          );
          draws = outcome.draws;
          release = outcome.release;
          comparisonOff = outcome.comparisonOff;
        }
      }
    } catch (error) {
      failed(error);
    }
    if (list?.select) {
      if (release.length || holds.decisions.some((id) => Object.hasOwn(pending, id))) {
        const selected = list.select([
          ...release,
          ...holds.decisions.filter((id) => !Object.hasOwn(pending, id)),
        ]);
        const overflow = holds.decisions.filter(
          (id) => !Object.hasOwn(pending, id) && !selected.decisions.includes(id),
        );
        holds = {
          ...selected,
          omitted: [
            ...(holds.omitted ?? []).filter((o) => !selected.decisions.includes(o.id)),
            ...overflow.map((id): Omission => ({ id, kind: "decision", reason: "space" })),
          ],
        };
        released = release.filter((id) => holds.decisions.includes(id));
        for (const id of released) delete pending[id];
      }
    }
  }
  const hidden = new Set(Object.values(pending));
  messages = messages.filter((m) => !hidden.has(m.id));
  const tell = async () =>
    messages.length
      ? await handOver(
          messages,
          await redactor(),
          MOST -
            ASK.length -
            2 -
            (help ? help.length + 2 : 0) -
            (holds.text ? holds.text.length + 2 : 0),
          waited,
        )
      : { text: "", told: [] };
  if (!holding && messages.length) {
    const opened = await currentHolding();
    if (opened?.permissionOnly)
      messages = messages.filter(({ id }) => !opened.permissionOnly?.(id));
  }
  const candidates = messages;
  let news = await tell();
  if (!holding && news.told.length < messages.length) {
    const opened = await currentHolding();
    if (opened) {
      onlyWhatMatters(opened);
      news = await tell();
    }
  }

  const ids = news.told.map(({ id }) => id);
  const delivered = new Set(ids);
  for (const { id } of messages) {
    if (delivered.has(id)) continue;
    const { path, from } = origins.get(id)!;
    const backlog = (waiting[path] ??= { from, ids: [] });
    backlog.from = Math.min(backlog.from, from);
    backlog.ids.push(id);
  }
  const saveLook = await write({
    ...last,
    waiting: Object.keys(waiting).length ? waiting : undefined,
    pending: Object.keys(pending).length ? pending : undefined,
    helpPending: undefined,
    startPending: undefined,
    done: positions,
    terminal: terminal ? terminal.positions(complete) : complete ? undefined : last.terminal,
    context,
    told: [...told, ...ids],
    versions: { ...versions, ...holds.versions },
  });
  const saved = async () => {
    await saveLook();
    if (released.length) {
      try {
        (await import("./comparison.ts")).delivered(settings, session, released);
      } catch (error) {
        failed(error);
      }
    }
  };
  const parts = [holds.text, news.text].filter(Boolean);
  if (parts.length) parts.push(ASK);
  if (help) parts.unshift(help);
  const omitted: Omission[] = [
    ...(holds.omitted ?? []),
    ...candidates
      .filter(({ id }) => !delivered.has(id))
      .map(({ id }): Omission => ({ kind: "message", id, reason: "space" })),
  ];
  // Draws already carry omissions in the told event, even when there is no context to send.
  if (
    !draws.length &&
    (!parts.length || (parts.length === 1 && help)) &&
    omitted.length &&
    !afterTools(hook_event_name)
  ) {
    did.push({
      kind: "told",
      session,
      on: hook_event_name,
      messages: [],
      decisions: [],
      characters: 0,
      left: messages.length,
      omitted,
      ...(relevance && { relevance }),
    });
  }
  if (!parts.length && !draws.length) {
    await saved();
    return undefined;
  }
  return {
    ...{ text: parts.join("\n\n"), told: ids, decisions: holds.decisions },
    ...{ left: messages.length - ids.length, saved },
    ...(relevance && { relevance }),
    omitted,
    ...(compare && { draws }),
    ...(comparisonOff && { comparisonOff: true }),
  };
}

/** Formats and the owner's lists only, so it needs no key for a model and asks none. */
const localRedactor = async () =>
  (await import("./open.ts")).openRedactor(process.env, {
    answer: () => Promise.reject(new Error("Local redaction asks no model.")),
    choose: () => Promise.reject(new Error("Local redaction asks no model.")),
    chooseEach: () => Promise.reject(new Error("Local redaction asks no model.")),
  });

/** How long a session waits for what holds, when it is not ready and the record is read for it. */
const LONGEST = 5_000;

async function searchHelpDue(settings: string, input: HookInput, folders: string[]) {
  const { session_id, hook_event_name: event, copilot } = input;
  const folder = join(settings, "looks");
  const pending = join(folder, session_id + ".search-help");
  const start = event === "SessionStart" || (copilot && event === "PreCompact");
  const origin = join(folder, session_id + ".search-origin");
  const waiting = existsSync(origin);
  const help =
    start ||
    ((copilot || input.antigravity || event === "UserPromptSubmit") && existsSync(pending));
  if (!help && !waiting) return false;
  const state = await connection(settings, input, folders, "search");
  if (state === "pending-origin") {
    if (!waiting) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      await writeFile(origin, "", { mode: 0o600 });
    }
  } else if (waiting) await rm(origin, { force: true });
  if (!help || !state) return false;
  if (
    (start && copilot) ||
    (await isOff(settings)) ||
    !(await switches(settings)).allows(session_id)
  ) {
    if (start) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      await writeFile(pending, "", { mode: 0o600 });
    }
    return false;
  }
  // A fresh start also clears any instructions owed from an earlier pause.
  try {
    await unlink(pending);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return start;
    throw error;
  }
}

function copilotInput(
  {
    sessionId,
    agentId,
    cwd,
    prompt,
  }: { sessionId: string; agentId?: string; cwd?: string; prompt?: string },
  event: string,
): HookInput {
  const name = copilotEvents.get(event);
  if (!name) throw new SetupError("Unknown Copilot hook event.");
  return {
    session_id: sessionId,
    agent_id: agentId,
    hook_event_name: name,
    cwd,
    prompt,
    copilot: true,
  };
}

if (import.meta.main) {
  let session: string | undefined;
  const did: NewEvent[] = [];
  const fail = (error: unknown) =>
    did.push({ kind: "failure", where: "hook", why: kindOf(error), ...(session && { session }) });
  try {
    const raw = JSON.parse(await text(process.stdin));
    const event = process.env.GROVEMEMORY_COPILOT_EVENT;
    const agy = process.env.GROVEMEMORY_ANTIGRAVITY_MANAGED === "1";
    const input: HookInput | undefined = agy
      ? antigravityInput(raw)
      : event
        ? copilotInput(raw, event)
        : raw;
    if (!input) process.exit();
    const output = (additionalContext: string) =>
      agy
        ? antigravityInstructions(additionalContext)
        : event
          ? { additionalContext }
          : { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } };
    if (process.env.GROVEMEMORY_MANAGED === "1") {
      const { alreadyHandled } = await import("./claude-hooks.ts");
      if (alreadyHandled(input, false)) process.exit();
    }
    session = input.session_id;
    const { GROVEMEMORY_CONFIG_DIR: settings, GROVEMEMORY_DIR: record } = process.env;
    if (!settings) throw new SetupError("GROVEMEMORY_CONFIG_DIR is not set.");

    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { "without-terminal": { type: "boolean" } },
    });
    if (input.agent_id || !isSessionId(session)) process.exit();
    const mode = await connectionMode(settings);
    // Only search-only sessions share startup help with subagents. Never
    // advance the root conversation's delivery state from a child hook.
    const child = agy && raw.conversationId !== session;
    if (child && (mode !== "search" || input.hook_event_name !== "SessionStart")) process.exit();
    if (mode === "search") {
      if (await searchHelpDue(settings, input, positionals)) {
        console.log(
          JSON.stringify(output(agy ? antigravityHelp(true) : sessionHelp(settings, true))),
        );
      }
      process.exit();
    }
    const state = await connection(settings, input, positionals, mode);
    if (!state) {
      // Explain search before the first prompt without granting access.
      if (
        agy &&
        mode === "interactive" &&
        input.hook_event_name === "SessionStart" &&
        (await searchHelpDue(settings, input, positionals))
      )
        console.log(JSON.stringify(output(antigravityHelp("pending"))));
      process.exit();
    }
    /** Without what holds, a session still gets what is new. */
    const openHolding = async () => {
      if (!record) return undefined;
      const late = Promise.withResolvers<never>();
      const wait = () => late.reject(new DOMException("It took too long.", "TimeoutError"));
      const timer = setTimeout(wait, LONGEST);
      try {
        const { openHolding: open } = await import("./holding.ts");
        return await Promise.race([open(), late.promise]);
      } catch (error) {
        fail(error);
        return undefined;
      } finally {
        clearTimeout(timer);
      }
    };
    const erased = async () => {
      const { LocalFolder } = await import("./storage.ts");
      const marks = record ? await new LocalFolder(record).list("erased") : [];
      return marks.map((path) => basename(path));
    };
    const instructions = agy ? antigravityHelp() : sessionHelp(settings);
    let skipped = false;
    const { hook_event_name: on } = input;
    const { liveLogs } = await import("./logs.ts");
    const news = await look(
      input,
      liveLogs(positionals).roots,
      settings,
      localRedactor,
      {
        instructions,
        automatic: state === "automatic",
        compare: async () => (await import("./open-usage.ts")).openUsage("hook"),
        ...{
          withoutTerminal: values["without-terminal"] ?? false,
          openHolding,
          erased,
          failed: fail,
          skipped: () => {
            skipped = true;
          },
          did,
        },
      },
      ({ text: additionalContext }) =>
        !additionalContext
          ? Promise.resolve()
          : new Promise<void>((resolve, reject) => {
              process.stdout.write(JSON.stringify(output(additionalContext)), (error) =>
                error ? reject(error) : resolve(),
              );
            }),
    );
    if (news) {
      const { text: additionalContext, told: messages, decisions, left } = news;
      const characters = additionalContext.length;
      const draws = news.draws ?? [];
      if (additionalContext !== instructions || draws.length) {
        did.push({
          kind: "told",
          session,
          on,
          messages,
          decisions,
          characters,
          left,
          ...(news.relevance && { relevance: news.relevance }),
          omitted: news.omitted ?? [],
          draws,
          ...(news.comparisonOff && { comparisonOff: true }),
        });
      }
    }
    // That it looked is written once for a prompt, and not after each round of tool calls.
    let batchMs: number | undefined;
    if (process.env.GROVEMEMORY_USAGE_DIR && (afterTools(on) || on === "UserPromptSubmit")) {
      try {
        const { batches } = await import("./comparison.ts");
        batchMs = batches(
          settings,
          session,
          afterTools(on) ? Math.round(performance.now()) : undefined,
        );
      } catch (error) {
        fail(error);
      }
    }
    if (!afterTools(on))
      did.push({
        kind: "health",
        session,
        ms: Math.round(performance.now()),
        ...(batchMs !== undefined && { batchMs }),
        ...(!skipped &&
          !did.some((one) => one.kind === "failure" && one.where === "hook") && {
            completed: "hook",
          }),
      });
  } catch (error) {
    const { GROVEMEMORY_CONFIG_DIR: settings } = process.env;
    if (!settings || !(await isOff(settings))) fail(error);
  }
  try {
    const { openUsage } = await import("./open-usage.ts");
    await openUsage("hook")?.add(...did);
  } catch (error) {
    console.error((error as Error).message); // the folder's name is wrong, and the session goes on
  }
  process.exit(); // what holds may still be waited for, by nobody
}

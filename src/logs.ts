/**
 * Reads coding agents' session logs: what the person typed, or picked in a question dialog, as message
 * items. The log readers exclude commands and generated prompts.
 *
 * Nothing leaves here unredacted: the record redacts what `src/save-logs.ts` adds, and `readLogs`
 * needs a step of its own.
 */
import { type LongMessage, messageText, opening } from "./long-message.ts";
import { t3, t3Prompts, type T3Thread, t3Version } from "./t3.ts";
import { isSessionId } from "./ids.ts";
import { CopilotLog, unattendedPrompt } from "./copilot-logs.ts";
import { CodexLog } from "./codex-logs.ts";
import { isOpenCodeRoot, openCodeRoot } from "./opencode.ts";
import { antigravityChild } from "./antigravity.ts";
import { agents, readerFor, searchAgents, searchRoots, type SearchHarness } from "./agents.ts";
import { inOrder } from "./order.ts";
import { git } from "./git.ts";
import { createZstdDecompress } from "node:zlib";
import { createHash } from "node:crypto";
import { constants, createReadStream, existsSync, type ReadStream } from "node:fs";
import { access, glob, open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { kindOf, Progress, SetupError, stopsAll } from "./failure.ts";
import type { NowCalled, Repository } from "./github.ts";
import { type Copy, type Message, projectName } from "./items.ts";
import { endsLine, markLines, startsLine } from "./lines.ts";
import type { MemoryRecord } from "./record.ts";

export type NewMessage = Omit<Message, "receivedAt"> & LongMessage;
/** Gives the message back with everything private removed, or throws. */
export type Redact = (message: NewMessage) => Promise<NewMessage>;

export interface LogOptions {
  t3Sessions?: Map<string, T3Thread>;
  /** A hook tracks delayed terminal writes separately from transcript progress. */
  awaitingTerminal?: (offset: number) => void;
  /** A previously seen prompt has been taken back in the transcript. */
  rewound?: (message: string, at: string, source: NewMessage) => Promise<void>;
  /** A legacy event may already have been saved before its completed item arrived. */
  hasLegacy?: (id: string) => Promise<boolean>;
  notMine?: (text: string) => boolean;
  /** Only for re-redaction. Keep the layout the record received. */
  useOriginal?: (id: string, text: string) => boolean;
  allows?: (session: string, at: number, through?: number) => boolean;
  acceptsContext?: (session: string, project: string | undefined, at: string) => boolean;
  /** The project the owner set for a session, by the session's id. */
  projects?: Readonly<Record<string, string>>;
  /**
   * Asked once for each repository on GitHub that a message's `project` or `worked` would name, so
   * that one that was renamed is one project under its present name. Without it every name counts
   * as the logs have it.
   */
  nowCalled?: NowCalled;
  /** A lookup failed and the reader is using the logged name. */
  onNameFailure?: (reason: string) => void;
  /**
   * Told of each repository that a message's `project` or `worked` names: its project, and what
   * `nowCalled` has of it. That is undefined for one it doesn't know and for a folder of this machine
   * with no address on GitHub, which can go by the name of another repository.
   */
  onGitHub?: (project: string, repository: Repository | undefined) => void;
  /**
   * Leaves out what came in at the terminal. The log marks a prompt that a program typed or passed
   * there as the person's typing, so this is for an owner who types only in the app.
   */
  withoutTerminal?: boolean;
  /**
   * Leaves out what was said before this UTC time, in any log that has it. What a later message
   * answers and the session's title and work are still read from the rows before it.
   */
  since?: string | undefined;
  /** Leaves out the rows that a copied session's log starts with, which are the original's. */
  withoutCopied?: boolean;
  /** What was found out before, so that it is not asked again. */
  known?: Known;
  /** False finds where a session works only by the repositories it names, and asks git nothing. */
  byFolder?: boolean;
}

/** What the project at an address or in a folder is called, for as long as the caller keeps it. */
export class Known {
  #sessions?: Map<string, T3Thread>;
  #version?: string;
  projected() {
    const version = t3Version();
    if (!this.#sessions || !version || this.#version !== version) {
      this.#version = version;
      this.#sessions = t3().sessions;
    }
    return this.#sessions;
  }
  antigravity?: import("./antigravity-entries.ts").AntigravityIndex;
  /** Every former name found, with the name now. */
  readonly renamed = new Map<string, string>();
  /** Names to exclude from event matching until a lookup succeeds. */
  readonly unanswered = new Map<string, string>();
  failures = 0;
  readonly names = new Map<string, Promise<string>>();
  readonly places = new Map<string, Promise<Place | undefined>>();
  readonly #missing = new Set<string>();

  missing(folder: string) {
    this.#missing.add(folder);
  }

  /** Looks again in the folders that were in no repository: one may be there by now. */
  retryFolders() {
    this.#sessions = undefined;
    for (const folder of this.#missing) this.places.delete(folder);
    this.#missing.clear();
    this.failures = 0;
  }
}
/** A project that is asked about only when a message needs its name. */
type Place = () => Promise<string> | string;

/** How a message was given: on its own, while the session worked, in a dialog, as `/name words`, as `!`. */
export type Way = "typed" | "mid-turn" | "dialog" | "command" | "shell";
interface Found {
  answeringStart?: number;
  answeringSession?: string;
  answeringProjects?: string[];
  cwd?: string;
  place?: Place;
  legacyIds?: string[];
  message: NewMessage;
  way: Way;
  terminal: boolean;
}
type Count = (what: string) => void;

/** How much of a marked paste is kept. What it was answering is kept whole: a later step reads options and proposals there. */
const PASTE = 500;

// biome-ignore lint/suspicious/noExplicitAny: a log row has no published shape; every use checks it.
type Row = any;

/** One log, or the part of it that was added after the byte `from`. */
interface Part {
  history?: {
    harness: "codex" | "copilot";
    onHelper?: (session: string, parent: string) => void;
    files?: string[];
    fallback?: {
      repositories: Map<string, { cwd: string; place: Place }>;
      parents: Map<string, string>;
      resolve(
        session: string,
        location: { cwd?: string; place?: Place },
      ): Promise<string | undefined>;
    };
    observe: (
      row: Row,
      project: () => Promise<string | undefined>,
      fileSession?: string,
    ) => Promise<void>;
  };
  /** Only history reads observe Claude rows, including those in a helper's own file. */
  skippedCall?: (id: string) => Promise<void>;
  observe?: (row: Row, project: () => Promise<string | undefined>) => Promise<void>;
  helper?: boolean;
  /** SQLite owns identity and statement text for this scan. */
  historyStore?: boolean;

  path: string;
  from: number;
  /** Where to start reading, for what a message after `from` answers and the session's title. */
  start: number;
  /** For the store, in a Claude log: what `ended` gave when the log was last read to `start`. */
  resume?: Resume;
  /** Told once, when every whole row is read: the byte to read on from, and what to resume with. */
  ended?: (at: number, state: Resume) => void;
}

/** Where a reply stands in a log. */
interface ReplyAt {
  begin: number;
  end: number;
  at: string;
  said: boolean;
  /** The hashes of the ids of the questions it asked. */
  asked?: string[];
}
/**
 * What later rows of a Claude log can refer back to. It is saved, so it holds places, times and
 * hashes, and nothing a log can put text in.
 */
export interface Resume {
  replies: ReplyAt[];
  /** Whether `replies` has every reply from the start of the log. */
  whole: boolean;
  /** Questions not answered yet, by the hash of the id, with the place of the row that asked. */
  dialogs: [id: string, begin: number, end: number][];
  /** When the last timed row of each session was, by the hash of its name. */
  times: [session: string, at: number][];
}
/** How many replies a resume keeps the place of. An older one is found by reading the log again. */
const REPLIES_KEPT = 64;
const placeKey = (value: string) => createHash("sha256").update(value).digest("hex");

// Header and inherited-answer reads stop before EOF. Returning from a composed
// stream's iterator can surface that intentional stop as an AbortError.
async function* archiveChunks(input: ReadStream) {
  const decoder = createZstdDecompress();
  input.on("error", (error) => decoder.destroy(error));
  try {
    yield* input.pipe(decoder).iterator({ destroyOnReturn: false });
  } finally {
    input.destroy();
    decoder.destroy();
  }
}

const MAX_LINE = 64 << 20;

/**
 * Each line and the byte after it, and whether it is whole or its end is not there yet. By bytes, as
 * `readline` also breaks a line at U+2028, which JSON leaves inside a string.
 * Report oversized rows as blank so checkpoints still advance over their bytes.
 */
export async function* lines(
  path: string,
  start: number,
  archives = false,
  highWaterMark = 1 << 20,
): AsyncGenerator<{ line: string; end: number; whole: boolean; size: number }> {
  let parts: Buffer[] = [];
  let held = 0;
  let read = start;
  const input = createReadStream(path, { start, highWaterMark });
  const stream = archives && path.endsWith(".zst") ? archiveChunks(input) : input;
  for await (const chunk of stream) {
    let from = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      const size = held + end - from;
      const line =
        size > MAX_LINE
          ? ""
          : parts.length
            ? Buffer.concat([...parts, chunk.subarray(from, end)]).toString()
            : chunk.toString("utf8", from, end);
      parts = [];
      held = 0;
      from = end + 1;
      yield { line, end: read + from, whole: true, size };
    }
    held += chunk.length - from;
    if (held > MAX_LINE) parts.length = 0;
    else if (from < chunk.length) parts.push(chunk.subarray(from));
    read += chunk.length;
  }
  yield { line: Buffer.concat(parts).toString(), end: read, whole: false, size: held };
}

/** Main-session assistant activity for the feeder's retrospective log scans. */
export async function* assistantRows(path: string) {
  for await (const { line } of lines(path, 0)) {
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // damaged, or still being written
    }
    if (row?.type !== "assistant" || row.isSidechain || !Array.isArray(row.message?.content))
      continue;
    const session = row.forkedFrom?.sessionId ?? row.sessionId;
    const at = new Date(row.timestamp);
    if (!session || Number.isNaN(at.getTime())) continue;
    yield { row, session: String(session), at };
  }
}

/** Batch commands take individual projects. The feeder and hook take roots of live logs. */
export type LogFolders = string[] | { roots: string[] };

/** Explicit project folders or parents replace the agents' defaults. */
export function liveLogs(given: string[]) {
  if (given.length) return { roots: [...new Set(given)] };
  const defaults = agents.map((agent) => agent.folder);
  if (existsSync(openCodeRoot())) defaults.push(openCodeRoot());
  const roots = defaults.filter((path) => existsSync(path));
  return { roots: roots.length ? roots : defaults };
}

export const unavailableFolder = (error: unknown) =>
  ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(
    (error as NodeJS.ErrnoException).code ?? "",
  );

const projectLogs = ["*.jsonl", "*/remote-control/*.jsonl"];
// A root may itself be a project, so its children can also be session folders.
export type LogLevel =
  | "brain"
  | "conversation"
  | "generated"
  | "transcripts"
  | "projects"
  | "root"
  | "project"
  | "session"
  | "remote"
  | "history-root"
  | "history-project"
  | "sessions"
  | "year"
  | "month"
  | "day"
  | "session-state"
  | "copilot"
  | "helpers"
  | "workflows";
export function logChild(level: LogLevel, name: string, history = false) {
  if (
    level === "brain" ||
    level === "conversation" ||
    level === "generated" ||
    level === "transcripts"
  )
    return antigravityChild(level, name);
  if (level === "helpers" && name === "workflows") return "workflows";
  if (level === "helpers") return /^agent-.*\.jsonl$/.test(name) ? "log" : undefined;
  if (level === "workflows") return "helpers"; // a folder for each run
  if (history) {
    if ((level === "project" || level === "session") && name === "subagents") return "helpers";
    if (level === "copilot" && name === "workspace.yaml") return "log";
    if ((level === "day" || level === "root") && name.endsWith(".jsonl.zst")) return "log";
  }
  if (level === "session-state") return "copilot";
  if (level === "copilot") return name === "events.jsonl" ? "log" : undefined;
  if (level === "history-root") return name.endsWith(".jsonl") ? "log" : "history-project";
  if (level === "history-project") return name.endsWith(".jsonl") ? "log" : undefined;
  if (level === "sessions")
    return /^\d{4}$/.test(name) ? "year" : history ? "history-project" : undefined;
  if (level === "year") return /^\d{2}$/.test(name) ? "month" : undefined;
  if (level === "month") return /^\d{2}$/.test(name) ? "day" : undefined;
  if (level === "day") return name.endsWith(".jsonl") ? "log" : undefined;
  if (level === "projects") return "project";
  if (level !== "session" && name.endsWith(".jsonl")) return "log";
  if (level === "root") return "project";
  if (level === "remote") return;
  if (name === "remote-control") return "remote";
  if (level === "project") return "session";
}

const noLogs = (folder: string) =>
  new SetupError(
    `No session log is in ${folder}. Name a folder that holds the .jsonl files themselves or, for the feeder and hook, their parent.`,
  );

/** Batch readers require logs in each project. Live readers also accept parents and skip bad roots. */
export async function filesOf(
  source: LogFolders,
  skippedRoot?: (folder: string) => void,
): Promise<string[]> {
  return (await scanLogs(source, skippedRoot)).files;
}

/** An empty folder below a parent is normal. One that cannot be read is reported and makes a scan incomplete. */
export async function scanLogs(
  source: LogFolders,
  skippedRoot?: (folder: string) => void,
  includeHelpers = false,
  archives = false,
  readers?: Map<string, "codex" | "copilot">,
) {
  let complete = true;
  const files = new Set<string>();
  const skipped = new Set<string>();
  let firstError: unknown;
  let watchingProjects = false;
  const conversations = new Set<string>();

  const helpers = "*/subagents/{agent-*,workflows/*/agent-*}.jsonl";
  // Glob hides inaccessible directories and skips linked projects. Walk the same levels as watchLogs.
  const scan = async (folder: string, level: LogLevel): Promise<boolean> => {
    await access(folder, constants.R_OK | constants.X_OK);
    let any = false;
    if (includeHelpers && (level === "project" || level === "root")) {
      for await (const path of glob(helpers, { cwd: folder })) {
        files.add(join(folder, path));
        any = true;
      }
    }
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      // Keep connections alive even before the first transcript appears.
      if (level === "brain" && !includeHelpers && entry.isDirectory() && isSessionId(entry.name))
        conversations.add(entry.name);
      const child =
        archives && (level === "day" || level === "root") && entry.name.endsWith(".jsonl.zst")
          ? "log"
          : logChild(
              level,
              entry.name,
              (level === "brain" && includeHelpers) || (level === "sessions" && archives),
            );
      if (!child) continue;
      const path = join(folder, entry.name);
      try {
        const target = entry.isSymbolicLink() ? await stat(path) : entry;
        if (child === "log") {
          if (!target.isFile()) continue;
          if (level === "day") readers?.set(path, "codex");
          if (level === "copilot") readers?.set(path, "copilot");
          files.add(path);
          any = true;
        } else if (target.isDirectory()) {
          if (await scan(path, child)) any = true;
        }
      } catch (error) {
        if (!unavailableFolder(error)) throw error;
        complete = false;
        skipped.add(path);
      }
    }
    return any;
  };

  const extra = archives ? searchRoots() : [];
  for (const folder of Array.isArray(source) ? source : source.roots) {
    if (!Array.isArray(source) && isOpenCodeRoot(folder)) continue;
    if (!isAbsolute(folder)) throw new Error("Name each folder of logs by its full path.");
    try {
      // Setup can start before Claude Code has created its first project.
      if (basename(folder) === "*") {
        await scan(await realpath(dirname(folder)), "projects");
        watchingProjects = true;
        continue;
      }
      const cwd = await realpath(folder);
      const level = extra.includes(folder) ? "history-root" : basename(folder);
      if (
        level === "history-root" ||
        level === "sessions" ||
        level === "session-state" ||
        (level === "brain" &&
          (!Array.isArray(source) || basename(dirname(folder)) === "antigravity-cli"))
      ) {
        await scan(cwd, level);
        watchingProjects = true;
      } else if (Array.isArray(source)) {
        let any = level === "brain" && (await scan(cwd, level));
        for await (const path of glob(
          archives
            ? [...projectLogs, "*.jsonl.zst"]
            : includeHelpers
              ? [...projectLogs, helpers]
              : projectLogs,
          {
            cwd,
          },
        )) {
          files.add(join(cwd, path));
          any = true;
        }
        if (!any) throw noLogs(folder);
      } else if (!(await scan(cwd, "root"))) skipped.add(folder);
    } catch (error) {
      // An agent may have been installed before its first session. The watcher still waits for it.
      if (extra.includes(folder) && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
      if (Array.isArray(source) || !unavailableFolder(error)) throw error;
      complete = false;
      firstError ??= error;
      skipped.add(folder);
    }
  }
  if (
    !watchingProjects &&
    !files.size &&
    skipped.size &&
    !(includeHelpers && !Array.isArray(source) && !firstError)
  ) {
    if (firstError && !skippedRoot) throw firstError;
    throw noLogs([...skipped].join(", "));
  }
  for (const folder of skipped) skippedRoot?.(folder);
  return { files: [...files].sort(), complete, conversations };
}

/** The `owner/name` in the address of a repository on GitHub. */
const addressOf = (url: string) =>
  /^(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
    url,
  )?.[1];

/** The address of the repository a folder is in, or its folder. A home folder is nobody's project. */
export async function repositoryAt(folder: string): Promise<string | undefined> {
  // Most folders in old logs are gone. Asking Git about one starts a process to learn the same.
  if (!(await stat(folder).catch(() => undefined))?.isDirectory()) return undefined;
  const shared = (
    await git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir")
  ).trim();
  if (!shared) return undefined;
  const root = basename(shared) === ".git" ? dirname(shared) : shared; // the same for a worktree
  if (root === homedir()) return undefined;
  const from = (await git(folder, "remote", "get-url", "origin")).trim() || root;
  return from === homedir() ? undefined : from;
}

interface Words {
  /** Before uploads, pastes and long messages are shortened. */
  typed: string;
  body: { text: string } & LongMessage;
  cut: boolean;
  /** False when there is only a picture or a file. */
  any: boolean;
  pasted: boolean;
}

interface Stretch {
  pasted: boolean;
  text: string;
}

/**
 * What of a message was typed and what was pasted. A paste can hold any text, the app's own tags too,
 * so it goes as far as it can: to the last closing tag in the message that may be its own, which names
 * its id or none. The same goes for each opening tag in what that takes in, since it can be a paste's
 * too. The app closes every paste, so an opening tag in one that nothing closes is only text. One that
 * stands outside and is not closed takes in the rest. So no paste has a line outside a pasted part.
 */
function stretchesOf(text: string): Stretch[] {
  type Close = { index: number; end: number };
  const closes = new Map<string | undefined, Close>();
  for (const { 0: tag, 1: id, index } of text.matchAll(/<\/pasted_content(?: id="([^"<>]*)")?>/g))
    closes.set(id, { index, end: index + tag.length });
  const lastFor = (id: string | undefined, after: number) =>
    [closes.get(id), closes.get(undefined)]
      .filter((close) => close !== undefined && close.index >= after)
      .sort((a, b) => (b?.index ?? 0) - (a?.index ?? 0))[0];

  const parts: Stretch[] = [];
  const openings = /<pasted_content id="([^"<>]*)">/g;
  let from = 0;
  for (let tag = openings.exec(text); tag; tag = openings.exec(text)) {
    const start = openings.lastIndex;
    let close = lastFor(tag[1], start) ?? { index: text.length, end: text.length };
    for (let inner = openings.exec(text); inner; inner = openings.exec(text)) {
      if (inner.index >= close.end) break;
      const other = lastFor(inner[1], openings.lastIndex);
      if (other && other.end > close.end) close = other;
    }
    if (tag.index > from) parts.push({ pasted: false, text: text.slice(from, tag.index) });
    const paste = text.slice(start, close.index).replace(/^\r?\n|\r?\n$/g, "");
    parts.push({ pasted: true, text: paste });
    from = openings.lastIndex = close.end;
  }
  if (from < text.length) parts.push({ pasted: false, text: text.slice(from) });
  return parts;
}

/** The text with each line of a paste marked. `tidy` is done to each part by itself, before that. */
export function pastes(text: string, limit = PASTE, tidy = (part: string) => part) {
  let shorter = "";
  let [cut, pasted, isAfter] = [false, false, false];
  for (const part of stretchesOf(text)) {
    const words = tidy(part.text);
    if (!part.pasted) {
      if (isAfter && words && !startsLine(words)) shorter += "\n";
      shorter += words;
      isAfter = false;
      continue;
    }
    if (shorter && !endsLine(shorter)) shorter += "\n";
    shorter += markLines("[pasted]", opening(words, limit));
    if (words.length > limit) {
      cut = true;
      shorter += `\n[pasted text, cut from ${words.length} characters]`;
    }
    pasted = isAfter = true;
  }
  return { shorter, cut, pasted };
}

/** The original log layout, only for re-redacting messages saved before line marks. */
function originalPastes(text: string) {
  let cut = false;
  let pasted = false;
  const shorter = text.replace(
    /<pasted_content id="([^"]*)">\n?(.*?)\n?<\/pasted_content(?: id="\1")?>/gs,
    (_, _id, paste: string) => {
      pasted = true;
      if (paste.length <= PASTE) return paste;
      cut = true;
      return `${opening(paste, PASTE)}\n[pasted text, cut from ${paste.length} characters]`;
    },
  );
  return { shorter: nameUploads(shorter), pasted, cut };
}

/** The app puts an upload in its own folder and its path in the message. */
const UPLOAD = /@"[^"]*\/uploads\/[0-9a-f-]{36}\/(?:[0-9a-f]{8}-)?([^"/]+)"/g;
/** Only Claude Code writes reminders of its own into a message. In another agent's the person typed them. */
const withoutReminders = (text: string, claude: boolean) =>
  claude ? text.replace(/<system-reminder>.*?<\/system-reminder>/gs, "") : text;
const nameUploads = (text: string) => text.replace(UPLOAD, "[file attached: $1]");

/** The words of a message, with each picture and file named and a long paste cut to its opening. */
function wordsOf(
  content: Row,
  legacy = false,
  claude = true,
  matchesSaved?: (text: string) => boolean,
  full = false,
): Words {
  const blocks: Row[] = typeof content === "string" ? [{ type: "text", text: content }] : content;
  const whole = blocks
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n")
    .toWellFormed();
  const typed = withoutReminders(whole, claude);
  const read = legacy
    ? originalPastes(typed)
    : // By parts, so that nothing in a paste can take away where it ends.
      pastes(whole, full ? Infinity : PASTE, (part) => nameUploads(withoutReminders(part, claude)));
  const { pasted } = read;
  const any = pasted || typed.replace(UPLOAD, "").trim() !== "";
  const pictures = blocks.filter((block) => block?.type === "image").length;
  const note = pictures
    ? `\n[${pictures === 1 ? "picture" : `${pictures} pictures`} attached]`
    : "";
  if (full) return { typed, body: { text: read.shorter.trim() + note }, cut: false, any, pasted };
  const { cut, ...body } = messageText(read.shorter.trim(), note, matchesSaved);
  return { typed, body, cut: read.cut || cut, any, pasted };
}

/**
 * How many of a session's last commands and pull requests say what it works on. With the title,
 * twenty held the right project for 110 of 114 labelled decisions.
 */
const LAST = 20;

/** The repositories that a call to a tool names, and the folders it works in. */
function placesOf(input: Row): { names: string[]; folders: string[] } {
  const command: string = typeof input?.command === "string" ? input.command : "";
  const names: string[] = [];
  for (const [, args = ""] of command.matchAll(
    /(?:^|[;&|(\n])\s*gh[ \t]+((?:"[^"]*"|'[^']*'|[^"';&|)\n])*)/g,
  )) {
    const words =
      args
        .match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)
        ?.map((word) => word.replace(/^["']|["']$/g, "")) ?? [];
    if (words[0] === "api") {
      // The endpoint is the first positional argument. An option value can itself look like a path.
      for (let i = 1; i < words.length; i++) {
        const word = words[i] ?? "";
        if (
          /^(?:-X|-F|-f|-H|-q|-t|--(?:method|field|raw-field|header|jq|template|cache|hostname|input))$/.test(
            word,
          )
        )
          i++;
        else if (!word.startsWith("-")) {
          const address = /^\/?repos\/([\w.-]+\/[\w.-]+)(?:[/?#]|$)/.exec(word)?.[1];
          if (address) names.push(address);
          break;
        }
      }
    } else {
      for (const [i, word] of words.entries()) {
        if (word === "--") break;
        const value =
          word === "-R" || word === "--repo"
            ? words[i + 1]
            : /^(?:--repo|-R)=(.+)$/.exec(word)?.[1];
        if (value && /^[\w.-]+\/[\w.-]+$/.test(value)) names.push(value);
      }
    }
  }
  const entered = /(?:^|[\s;&|(])(?:cd|git -C) +["']?((?:~|\/)[^\s"';&|)]*)/g;
  const folders = [...command.matchAll(entered)].map(([, folder = ""]) =>
    folder.replace(/^~/, homedir()),
  );
  if (typeof input?.file_path === "string") folders.push(dirname(input.file_path));
  return { names, folders };
}

/** Each once, the most frequent first. */
function mostUsed(names: string[]): string[] {
  const counts = Map.groupBy(names, (name) => name);
  return [...counts].sort(([, a], [, b]) => b.length - a.length).map(([name]) => name);
}

/** Answer strings can be free text, one label or a list of selections. */
function dialogAnswer(question: Row, answer: string) {
  const labels: string[] = question.options.map((option: Row) => option.label);
  labels.sort((a, b) => b.length - a.length);
  const parts: string[] = [];
  let rest = answer;
  while (rest) {
    const label = labels.find(
      (value) => value === rest || (question.multiSelect && rest.startsWith(value + ",")),
    );
    if (!label) {
      parts.push(rest);
      break;
    }
    parts.push(markLines("[picked]", label));
    rest = rest.slice(label.length).replace(/^,\s*/, "");
  }
  return parts.join("\n");
}

/** A question as the person saw it. */
const asked = (question: Row) =>
  [
    question.question,
    ...question.options.map((option: Row) => `- ${option.label}: ${option.description}`),
  ]
    .join("\n")
    .toWellFormed();

function statement(row: Row) {
  const synthetic = row.message?.model === "<synthetic>";
  if (synthetic && !row.isApiErrorMessage) return;
  const blocks: Row[] = Array.isArray(row.message?.content) ? row.message.content : [];
  const text = blocks
    .map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("")
    .trim();
  if (text) return { at: row.timestamp, text, model: synthetic ? undefined : row.message.model };
}

/** What a message was answering: its text, the model that wrote it and when. */
export function answeringOf({ at, text, model }: { at: string; text: string; model?: string }) {
  const time = new Date(at);
  return {
    answering: text.toWellFormed(),
    ...(!Number.isNaN(time.getTime()) && { answeringAt: time.toISOString() }),
    ...(typeof model === "string" && model && { model }),
  };
}

export const wholeFiles = async (folders: string[]) =>
  (await filesOf(folders)).map((path): Part => ({ path, from: 0, start: 0 }));

/** A tail scan needs the rollout header even when it starts halfway through a turn. */
async function readerAt(path: string, archives = false) {
  for await (const { line } of lines(path, 0, archives)) {
    if (!line.trim()) continue;
    try {
      return readerFor(JSON.parse(line));
    } catch {
      return;
    }
  }
}

const rollout = (path: string) => basename(path).startsWith("rollout-");

export async function sessionOfLog(path: string) {
  if (basename(path) === "transcript_full.jsonl") {
    const agy = (await import("./antigravity-entries.ts")).conversation(path);
    if (agy) return agy.session;
  }
  if (basename(path) === "events.jsonl" && basename(dirname(dirname(path))) === "session-state")
    return basename(dirname(path));
  if (!rollout(path)) return basename(path, ".jsonl");
  // Dashes belong to the id. An underscore can separate a rollout id, so check the header.
  const standard = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([^_]+)\.jsonl$/.exec(basename(path));
  if (standard) return standard[1];
  const reader = await readerAt(path);
  return reader instanceof CodexLog ? reader.session : basename(path, ".jsonl");
}

/** Locate a parent in the same agent's logs, even across rollout dates. */
export async function parentLog(path: string, session: string, files?: string[]) {
  if (!isSessionId(session)) return;
  const folder = dirname(path);
  if (basename(path) === "transcript_full.jsonl") {
    const agy = (await import("./antigravity-entries.ts")).conversation(path);
    if (agy) return join(agy.brain, session, ".system_generated", "logs", "transcript_full.jsonl");
  }
  if (basename(path) === "events.jsonl" && basename(dirname(folder)) === "session-state")
    return join(dirname(folder), session, "events.jsonl");
  if (!rollout(path)) {
    const name = session + ".jsonl";
    return files ? files.find((file) => basename(file) === name) : join(folder, name);
  }
  return (await rolloutFile(path, session, { files }))?.path;
}

// A history position names a rollout. After an edit its name ends in <session>_<rollout>.
async function rolloutFile(
  path: string,
  id: string,
  { files, history, archives }: { files?: string[]; history?: boolean; archives?: boolean },
) {
  if (!isSessionId(id)) return;
  const folder = dirname(path);
  const root = join(folder, "../../..");
  const dated = basename(root) === "sessions";
  const cwd = dated ? root : folder;
  const pattern = (dated ? "????/??/??/" : "") + "rollout-*" + id + ".jsonl";
  const candidates = files ?? glob(archives ? [pattern, pattern + ".zst"] : pattern, { cwd });
  for await (const file of candidates) {
    const candidate = files ? file : join(cwd, file);
    const name = basename(basename(candidate, ".zst"), ".jsonl");
    if (!rollout(candidate) || !(name.endsWith("-" + id) || (history && name.endsWith("_" + id))))
      continue;
    const reader = await readerAt(candidate, archives);
    if (!(reader instanceof CodexLog) || !isSessionId(reader.session)) continue;
    if (reader.session === id && name.endsWith("-" + id)) return { path: candidate, reader };
    if (history && name.endsWith("-" + reader.session + "_" + id))
      return { path: candidate, reader };
  }
}

async function* rolloutHistory(path: string, reader: CodexLog, archives = false) {
  const seen = new Set<string>();
  while (reader.history && !seen.has(reader.history.rollout)) {
    const { rollout, end } = reader.history;
    seen.add(rollout);
    const parent = await rolloutFile(path, rollout, { history: true, archives });
    if (!parent) return;
    yield { ...parent, end };
    path = parent.path;
    reader = parent.reader;
  }
}

// Codex assembles replies inside its reader, including from parent rollouts.
// Apply source-project removals there, before text can cross a fork or cwd change.
type Source = { earliest?: number; sourceSession?: string; projects?: string[] };
type Context = (row: Row) => Promise<Source | undefined>;
async function codexSource(reader: CodexLog, row: Row, context: Context) {
  // A rewritten fork can carry its parent’s answer into the first local turn.
  const thread = row.payload?.thread_id;
  const sessionId =
    typeof thread === "string" && thread && thread !== reader.session
      ? thread
      : (reader.copied && reader.forkedFrom) || reader.session;
  return context({ sessionId, cwd: reader.cwd, timestamp: row.timestamp });
}

type HistoryRead = Part["history"] & { placeOf: (from: string) => Place | undefined };

function registerRepository(log: CodexLog, meta: Row, history: HistoryRead) {
  const from = meta?.git?.repository_url;
  if (!history.fallback || !log.session || typeof log.cwd !== "string" || typeof from !== "string")
    return false;
  const place = history.placeOf(from.trim());
  if (!place) return false;
  history.fallback.repositories.set(log.session, { cwd: log.cwd, place });
  return true;
}

/** Replay only the shared prefix into the answer reader. Never yield its prompts. */
async function inheritedReply(
  path: string,
  reader: CodexLog,
  allows?: LogOptions["allows"],
  history?: HistoryRead,
  context?: Context,
) {
  for await (const { path: parent, end } of rolloutHistory(path, reader, !!history)) {
    let original: CodexLog | undefined;
    let prompted = false;
    for await (const part of lines(parent, 0, !!history)) {
      if (part.end > end) break;
      let row: Row;
      try {
        row = JSON.parse(part.line);
      } catch {
        continue;
      }
      if (!original) {
        const first = readerFor(row);
        if (!(first instanceof CodexLog)) return;
        original = first;
        if (history) registerRepository(original, row.payload, history);
      } else if (row) {
        const source = context ? await codexSource(original, row, context) : {};
        if (
          original.row(
            row,
            0,
            source ? allows : () => false,
            source?.projects,
            source?.sourceSession,
          )
        )
          prompted = true;
      }
      if (part.end === end) break;
    }
    if (original?.lastReply)
      return {
        ...original.lastReply,
        sourceSession: original.lastReply.sourceSession ?? original.session,
      };
    if (!original || prompted) return;
  }
}

// A rollout can end inside a Zstandard frame. Keep complete lines already
// decoded, as for a partial JSON row. Growth invalidates the store checkpoint.
async function* storeLines(path: string, start: number, highWaterMark?: number) {
  try {
    yield* lines(path, start, true, highWaterMark);
  } catch (error) {
    if (!path.endsWith(".zst") || (error as NodeJS.ErrnoException).code !== "Z_BUF_ERROR")
      throw error;
  }
}

function invalidHeader(row: Row) {
  return (
    (row.type === "session_meta" && typeof row.payload?.id !== "string") ||
    (row.type === "session.start" && typeof row.data?.sessionId !== "string")
  );
}

/** Read only enough of a changed log to link helpers before importing any entries. */
export async function historyHeader(path: string, harness?: "codex" | "copilot" | SearchHarness) {
  let pending: string | undefined;
  const expected = searchAgents.find((agent) => agent.harness === harness);
  for await (const { line } of storeLines(path, 0, 8192)) {
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      if (!expected) continue;
    }
    const agent =
      expected ?? (!harness && searchAgents.find((candidate) => candidate.matches(row)));
    if (agent) {
      if (agent.header(row)) return { harness: agent.harness };
      const warning = "Skipping unknown " + agent.name + " session format: " + path;
      if (process.send && process.connected) process.send({ warning });
      else console.error(warning);
      return;
    }
    if (typeof row?.type !== "string" || invalidHeader(row)) continue;
    if ((!harness || harness === "codex") && row?.type === "session_meta")
      return { harness: "codex" as const, header: new CodexLog(row.payload, true) };
    if ((!harness || harness === "copilot") && row?.type === "session.start")
      return { harness: "copilot" as const, header: new CopilotLog(row.data, row.timestamp, true) };
    // Queue and title rows can precede the first evidence of the entrypoint.
    if (
      !harness &&
      typeof row.sessionId === "string" &&
      !row.entrypoint &&
      row.type !== "user" &&
      row.type !== "assistant"
    ) {
      pending = row.sessionId;
      continue;
    }
    if (!harness && typeof (row.forkedFrom?.sessionId ?? row.sessionId) === "string")
      return {
        harness: "claude-code" as const,
        session: row.sessionId as string,
        t3: row.entrypoint === "t3-code",
      };
  }
  if (pending) return { harness: "claude-code" as const, session: pending, t3: undefined };
}

async function parentMetadata(files: string[], session: string) {
  for (const path of files) {
    if (!rollout(path) || !basename(path).includes(session)) continue;
    for await (const { line } of storeLines(path, 0)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row?.type === "session_meta" && row.payload?.id === session) return row.payload;
      } catch {
        /* Damaged header. */
      }
      break;
    }
  }
}

async function* rows(
  path: string,
  start: number,
  from: number,
  count: Count,
  reached: (end: number) => void,
  allows?: LogOptions["allows"],
  helper = false,
  history?: HistoryRead,
  context?: Context,
  /** Told where the last line starts when it is not whole, before that line is read. */
  partial?: (at: number) => void,
) {
  let reader = start ? await readerAt(path) : undefined;
  let firstPrompt = !start;
  const segment: { row: Row; end: number; reader: CopilotLog; initial: boolean }[] = [];
  // A Copilot fork can copy gigabytes before naming the owner. For history,
  // remember the byte range and translate it once the marker arrives.
  let range: { start: number; end: number; reader: CopilotLog } | undefined;
  async function* buffered() {
    yield* segment;
    if (!range) return;
    const { start, end, reader } = range;
    range = undefined;
    for await (const part of lines(path, start)) {
      if (part.end > end) break;
      let event: Row;
      try {
        event = JSON.parse(part.line);
      } catch {
        continue;
      }
      if (!event || event.isSidechain) continue;
      const offset = part.end - Buffer.byteLength(part.line) - Number(part.whole);
      const row = reader.historyRow(event, offset);
      if (row) yield { row, end: part.end, reader, initial: reader.changedCwd === undefined };
      if (part.end === end) break;
    }
  }
  let sawSegmentStart = start === 0;
  let local = false;
  let older = false;
  let complete = from;
  let pending: { row: Row; end: number; reader: CodexLog } | undefined;
  const source =
    history?.harness === "codex" && history.files
      ? storeLines(path, start)
      : lines(path, start, history?.harness === "codex");
  for await (const { line, end, whole, size } of source) {
    // A scan can stop between copied prompts and the marker that names their owner.
    if (!segment.length && !range && complete > from) {
      reached(complete);
      complete = from;
    }
    if (whole) {
      if (reader instanceof CopilotLog && !local) complete = end;
      else reached(end);
    } else partial?.(end - size);
    if (!line.trim()) continue;
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      count("damaged rows"); // or still being written: the next run reads it
      continue;
    }
    if (row === null || typeof row !== "object" || (row.isSidechain && !helper)) continue;
    if (!reader && history) {
      if (invalidHeader(row)) continue;
      let header: CodexLog | CopilotLog;
      if (history.harness === "codex" && row.type === "session_meta") {
        header = new CodexLog(row.payload, true);
        if (history.fallback) {
          let log = header;
          let meta = row.payload;
          const seen = new Set<string>();
          while (log.session && !seen.has(log.session)) {
            seen.add(log.session);
            if (registerRepository(log, meta, history)) break;
            const parent = log.parentSession;
            if (!parent) break;
            history.fallback.parents.set(log.session, parent);
            // Streaming scans resolve a helper before its parent's turn, even if
            // the parent is unchanged and will be skipped on this pass.
            if (!history.files) break;
            meta = await parentMetadata(history.files, parent);
            if (!meta) break;
            log = new CodexLog(meta, true);
          }
        }
      } else if (history.harness === "copilot" && row.type === "session.start") {
        header = new CopilotLog(row.data, row.timestamp, true);
      } else continue;
      reader = header;
      if (header.session && header.parentSession)
        history.onHelper?.(header.session, header.parentSession);
    }
    reader ??= readerFor(row);
    const offset = reader ? end - Buffer.byteLength(line) - Number(whole) : 0;
    if (reader instanceof CopilotLog && reader.session && !local) {
      if (forkNotice(row)) {
        const message = row.data.message;
        if (typeof message !== "string" || !message.startsWith("Forked from ")) continue;
        const marker = copilotFork(message);
        if (marker && marker.of !== reader.session) {
          const sessionId = marker.of;
          const parent =
            range ||
            segment.some((item) => item.initial && (item.row.type === "user" || item.row.event))
              ? await copilotHeader(path, sessionId)
              : undefined;
          for await (const item of buffered()) {
            item.row.forkedFrom = { sessionId };
            item.row.sessionId = sessionId;
            if (item.initial) {
              if (parent) item.row.cwd = parent.initialCwd;
              if (history) item.row.repository = parent?.initialRepository;
            }
            yield item;
          }
        } else count("damaged rows");
        // A copied context change belongs only to the segment it came from.
        reader.changedCwd = undefined;
        reader.changedRepository = undefined;
        sawSegmentStart = true;
        range = undefined;
        segment.length = 0;
        older = false;
        continue;
      }
      const time = Date.parse(row.timestamp);
      if (time > reader.started) {
        local = true;
        older = false;
        yield* buffered();
        segment.length = 0;
      } else {
        if (history) {
          if (row.type !== "session.start") {
            range ??= { start: offset, end, reader };
            range.end = end;
            older ||= time < reader.started;
          }
          continue;
        }
        const translated = reader.row(row, offset);
        if (translated) {
          older ||= time < reader.started;
          segment.push({
            row: translated,
            end,
            reader,
            initial: sawSegmentStart && reader.changedCwd === undefined,
          });
        }
        continue;
      }
    }
    if (reader) {
      const event = row;
      const source =
        context && reader instanceof CodexLog ? await codexSource(reader, event, context) : {};
      row =
        history && reader instanceof CopilotLog
          ? reader.historyRow(event, offset)
          : reader.row(
              event,
              offset,
              source ? allows : () => false,
              source?.projects,
              source?.sourceSession,
            );
      if (
        history &&
        reader instanceof CodexLog &&
        reader.session &&
        !reader.copied &&
        event.type === "response_item" &&
        (event.payload?.thread_id == null || event.payload.thread_id === reader.session)
      ) {
        yield {
          row: {
            event,
            offset,
            sessionId: reader.session,
            cwd: reader.cwd,
            helper: reader.helper,
            unattended: reader.unattended,
          },
          end,
          reader,
        };
      }
      // A review's own task_started follows its entry and identifies inherited turns.
      if (pending?.row.review?.copied) pending = undefined;
      if (!row) continue;
    }

    if (reader instanceof CodexLog) {
      if (firstPrompt && end > from && !row.reply && reader.history) {
        row.reply = await inheritedReply(path, reader, allows, history, context).catch((error) => {
          if (!unavailableFolder(error)) throw error;
        });
      }
      firstPrompt = false;
      // Hold one prompt so a legacy event and its completed item can arrive
      // in either order. Repeated identical prompts of the same kind are distinct.
      if (pending) {
        const prior = pending.row;
        if (
          !prior.review &&
          !row.review &&
          prior.turn === row.turn &&
          (!row.reply || row.reply === prior.reply) &&
          prior.legacy !== row.legacy &&
          prior.message.content[0].text === row.message.content[0].text
        ) {
          // A scan that reached the first row has already seen this prompt.
          const completed = prior.legacy ? row : prior;
          yield {
            row: {
              ...completed,
              reply: prior.reply,
              legacyIds: prior.legacy ? [prior.uuid] : undefined,
              ...(history && {
                historyIds: [
                  ...new Set([...(completed.legacyIds ?? []), (prior.legacy ? prior : row).uuid]),
                ],
              }),
            },
            end: pending.end,
            reader,
          };
          pending = undefined;
          continue;
        }
        yield pending;
      }
      pending = { row, end, reader };
    } else yield { row, end, reader, begin: end - size - Number(whole) };
  }
  // A first local prompt can share the timestamp of session.start.
  if (!older) {
    yield* buffered();
    if (complete > from) reached(complete);
  }
  if (pending) yield pending;
}

/** Every message in the parts of logs, once, not yet redacted. It must not be exported. */
export async function* find(
  parts: Part[],
  options: LogOptions,
  count: Count,
  /** Told of the byte after each whole row. */
  reached: (end: number) => void = () => {},
): AsyncGenerator<Found> {
  const {
    allows,
    acceptsContext,
    useOriginal,
    hasLegacy,
    notMine,
    projects = {},
    withoutTerminal = false,
    withoutCopied = false,
    since = "",
    nowCalled,
    onNameFailure,
    onGitHub,
    known: shared,
    byFolder = true,
  } = options;
  const seen = new Set<string>();
  const known = shared ?? new Known();

  const { renamed, names, places: repositories } = known;
  /** The project at `owner/name` on GitHub, under the name its repository has now. */
  const named = (address: string) => {
    let found = names.get(address);
    if (!found) {
      const was = projectName(address);
      const unavailable = () => {
        known.unanswered.set(address, was);
        return was;
      };
      // Bound the wait across a whole scan, even when thousands of messages name a repository.
      if (known.failures >= 2) return unavailable();
      found = Promise.resolve().then(async () => {
        let called: Repository | undefined;
        try {
          called = await nowCalled?.(address);
        } catch (error) {
          if (!known.failures)
            onNameFailure?.(error instanceof SetupError ? error.message : kindOf(error));
          names.delete(address);
          known.failures++;
          return unavailable();
        }
        known.unanswered.delete(address);
        const now = projectName(called?.address ?? address);
        if (now && now !== was) renamed.set(was, now);
        if (nowCalled) onGitHub?.(now || was, called);
        return now || was;
      });
      names.set(address, found);
    }
    return found;
  };
  const placeOf = (from: string): Place | undefined => {
    const address = addressOf(from);
    if (address) return () => named(address);
    const name = projectName(from);
    if (!name) return;
    return () => {
      onGitHub?.(name, undefined);
      return name;
    };
  };
  const placeAt = (folder: string) => {
    let found = repositories.get(folder);
    if (!found) {
      found = repositoryAt(folder).then((from) => {
        const place = from ? placeOf(from) : undefined;
        if (!place) known.missing(folder);
        return place;
      });
      repositories.set(folder, found);
    }
    return found;
  };
  const projectAt = async (folder: string) => (await placeAt(folder))?.();
  const projectOf = (row: Row, session: string) => {
    const set = projects[session] ?? projects[row.sessionId];
    if (typeof set === "string") return projectName(set) || undefined;
    return typeof row.cwd === "string" ? projectAt(row.cwd) : undefined;
  };

  for (const part of parts) {
    const { path, from, observe, helper, history, skippedCall, historyStore } = part;
    let sessions = options.t3Sessions;
    const projected = () => (sessions ??= known.projected());
    if (basename(path) === "transcript_full.jsonl") {
      const { antigravityMessages, conversation } = await import("./antigravity-entries.ts");
      if (conversation(path)) {
        for (const item of await antigravityMessages(
          path,
          from,
          { ...options, known, t3Sessions: projected() },
          reached,
        )) {
          if (seen.has(item.message.id)) continue;
          seen.add(item.message.id);
          yield item;
        }
        continue;
      }
    }
    const t3Prompt = t3Prompts();
    let { start, resume } = part;
    type Reply = { at: string; text: string; model?: string } & Source;
    /** What the session said in this file, in order. */
    const said: Reply[] = [];
    // Store scans need only the latest reply and the two Copilot turn boundaries.
    // A delayed prompt can predate that reply. Replay the prefix in that rare case.
    let latest: Reply | undefined;
    let runReply: Reply | undefined;
    let callReply: Reply | undefined;
    let runEnd = Infinity;
    let callEnd = Infinity;
    const sourceHistory = history && { ...history, placeOf };
    async function context(row: Row): Promise<Source | undefined> {
      const session = row.forkedFrom?.sessionId ?? row.sessionId;
      if (!acceptsContext || !session) return {};
      if (typeof session !== "string") return;
      let project = await projectOf(row, session);
      if (!project && history?.fallback && projects[session] === undefined) {
        const place = row.repository ? placeOf(row.repository) : row.place;
        project = await history.fallback.resolve(session, { cwd: row.cwd, place });
      }
      if (!acceptsContext(session, project, row.timestamp)) return;
      return { sourceSession: session, projects: project ? [project] : undefined };
    }
    // In a Claude log the store keeps the place of each reply, and reads one again when a prompt
    // that was sent before the latest reply needs the one before it. Reading the log again from
    // its start for each such prompt took 200 s for one log of 281 MB.
    const placed = !!historyStore && !history && !helper && !!observe;
    const replies: ReplyAt[] = [];
    let allReplies = true;
    const dialogPlaces = new Map<string, [begin: number, end: number]>();
    const earlierTimes = new Map<string, number>();
    async function rowAt(begin: number, end: number): Promise<Row> {
      const file = await open(path);
      try {
        const { buffer } = await file.read(Buffer.alloc(end - begin), 0, end - begin, begin);
        return JSON.parse(buffer.toString());
      } finally {
        await file.close();
      }
    }
    /** What the loop below asks of a row of a Claude log before it takes a reply from it. */
    async function accepted(row: Row): Promise<Source | undefined> {
      const owner = row.forkedFrom?.sessionId ?? row.sessionId;
      const time = row.sentAtMs ?? row.timestamp;
      if (allows && !allows(owner, new Date(time).getTime())) return;
      const project = await projectOf(row, owner);
      if (acceptsContext && owner && !acceptsContext(owner, project, time)) return;
      if (row.isCompactSummary) return;
      return { sourceSession: owner, projects: project ? [project] : undefined };
    }
    async function earlier(until: number, at: string, dialogId?: string) {
      if (placed) {
        const wanted = dialogId && placeKey(dialogId);
        for (let index = replies.length - 1; index >= 0; index--) {
          const place = replies[index]!;
          if (place.end >= until || place.at > at) continue;
          if (wanted ? !place.asked?.includes(wanted) : !place.said) continue;
          const row = await rowAt(place.begin, place.end);
          if (row.timestamp > at) continue;
          if (
            allows &&
            !allows(row.forkedFrom?.sessionId ?? row.sessionId, Date.parse(row.timestamp))
          )
            continue;
          const source = await context(row);
          if (!source) continue;
          if (dialogId) return { ...source, at: row.timestamp, text: "", model: row.message.model };
          const value = statement(row);
          if (value) return { ...value, ...source };
        }
        if (allReplies) return undefined;
      }
      let reply: Reply | undefined;
      for await (const item of rows(
        path,
        resume ? 0 : start,
        from,
        count,
        () => {},
        allows,
        helper,
        sourceHistory,
      )) {
        if (item.end >= until) break;
        const row = item.row;
        if (row.type !== "assistant" || row.timestamp > at || row.isCompactSummary) continue;
        if (
          allows &&
          !allows(row.forkedFrom?.sessionId ?? row.sessionId, Date.parse(row.timestamp))
        )
          continue;
        const source = await context(row);
        if (!source) continue;
        if (dialogId) {
          const blocks: Row[] = Array.isArray(row.message?.content) ? row.message.content : [];
          if (
            blocks.some(
              (block) =>
                block?.type === "tool_use" &&
                block.name === "AskUserQuestion" &&
                typeof block.id === "string" &&
                block.id === dialogId,
            )
          )
            reply = { ...source, at: row.timestamp, text: "", model: row.message.model };
        } else {
          const value = statement(row);
          if (value) reply = { ...value, ...source };
        }
      }
      return reply;
    }
    let beforeRun: number | undefined;
    let beforeCall: number | undefined;
    /** The model that asked and when, by the id of the call. */
    const dialogs = new Map<string, { at: string; model?: string } & Source>();
    if (resume) {
      // What a read from the start would know at this place, found again from the saved places.
      // The rules are applied as they are now.
      let found = false;
      for (const place of resume.replies.toReversed()) {
        if (!place.said) continue;
        const row = await rowAt(place.begin, place.end);
        const source = await accepted(row);
        const value = source && statement(row);
        if (!value) continue;
        latest = { ...value, ...source };
        found = true;
        break;
      }
      if (!found && !resume.whole) {
        // The saved places cannot tell: the log is read from its start.
        start = 0;
        resume = undefined;
      } else {
        replies.push(...resume.replies);
        allReplies = resume.whole;
        for (const [session, at] of resume.times) earlierTimes.set(session, at);
        const asking = new Map<number, [end: number, ids: Set<string>]>();
        for (const [id, begin, end] of resume.dialogs) {
          if (!asking.has(begin)) asking.set(begin, [end, new Set()]);
          asking.get(begin)![1].add(id);
        }
        for (const [begin, [end, ids]] of asking) {
          const row = await rowAt(begin, end);
          const source = await accepted(row);
          if (!source) continue;
          for (const block of Array.isArray(row.message?.content) ? row.message.content : [])
            if (
              block?.type === "tool_use" &&
              block.name === "AskUserQuestion" &&
              typeof block.id === "string" &&
              ids.has(placeKey(String(block.id)))
            ) {
              dialogs.set(block.id, { ...source, at: row.timestamp, model: row.message.model });
              dialogPlaces.set(block.id, [begin, end]);
            }
        }
      }
    }
    let title: string | undefined;
    let mode: string | undefined;
    /** The projects it worked in, in order. */
    const places: Place[] = [];
    const work = (place: Place | undefined) => {
      if (place) places.push(place);
      if (places.length > LAST) places.shift();
    };

    // Claude titles usually have no time. Keep only the last between timed rows
    // and check both neighbours, including rows the switch itself will hide.
    const previousTime = new Map<string, number>();
    const pendingTitles = new Map<string, Row>();
    async function flushTitle(session: string, next?: number) {
      const row = pendingTitles.get(session);
      if (!row || !observe) return;
      pendingTitles.delete(session);
      const project = await projectOf(row, session);
      const previous = previousTime.get(session) ?? earlierTimes.get(placeKey(session));
      // An entire off period can pass without a single timed row.
      const from = previous ?? next ?? Infinity;
      const to = next ?? Infinity;
      if (allows && !allows(session, Math.min(from, to), Math.max(from, to))) return;
      const times = [previous, next].filter((time) => time !== undefined);
      if (!times.length) times.push(NaN);
      for (const time of times) {
        const at = Number.isFinite(time) ? new Date(time).toISOString() : "";
        if (acceptsContext && !acceptsContext(session, project, at)) return;
      }
      await observe({ ...row, sentAtMs: previous ?? next }, async () => project);
    }

    prompts: for await (const item of rows(
      path,
      start,
      from,
      count,
      reached,
      allows,
      helper,
      sourceHistory,
      acceptsContext ? context : undefined,
      part.ended &&
        ((at) => {
          const said = replies.flatMap((reply, index) => (reply.said ? [index] : []));
          const cut = said.length > REPLIES_KEPT;
          for (const [session, time] of previousTime) earlierTimes.set(placeKey(session), time);
          part.ended?.(at, {
            replies: cut ? replies.slice(said.at(-REPLIES_KEPT)) : replies,
            whole: allReplies && !cut,
            dialogs: [...dialogPlaces].map(([id, [begin, end]]) => [placeKey(id), begin, end]),
            times: [...earlierTimes],
          });
        }),
    )) {
      const { row, end, reader } = item;
      const begin = "begin" in item ? item.begin : undefined;
      if (historyStore && reader && !history) break;
      if (
        historyStore &&
        !reader &&
        typeof (row.forkedFrom?.sessionId ?? row.sessionId) !== "string"
      )
        continue;
      const owner = row.forkedFrom?.sessionId ?? row.sessionId;
      const inT3 = reader instanceof CodexLog ? reader.t3 : !reader && row.entrypoint === "t3-code";
      const thread = inT3 ? projected().get(owner) : undefined;
      const automated =
        inT3 &&
        automatedT3(row, thread, t3Prompt, !!reader, !!helper, () => {
          if (end > from) count(WAITING_T3);
        });
      if (placed && !reader && row.type === "assistant" && !row.isCompactSummary) {
        const blocks: Row[] = Array.isArray(row.message?.content) ? row.message.content : [];
        const asked = blocks.flatMap((block) =>
          block?.type === "tool_use" &&
          block.name === "AskUserQuestion" &&
          typeof block.id === "string"
            ? [placeKey(String(block.id))]
            : [],
        );
        const said = !!statement(row);
        if (said || asked.length) {
          // Only canonical timestamps go into a cursor. For other spellings compare the
          // original value after seeking to this row, as a read from the start would.
          if (begin !== undefined) {
            const time = new Date(row.timestamp);
            const at =
              Number.isFinite(time.getTime()) && time.toISOString() === row.timestamp
                ? row.timestamp
                : "";
            replies.push({ begin, end, at, said, ...(asked.length && { asked }) });
          }
        }
      }
      let place: Promise<string | undefined> | undefined;
      const rowProject = async () =>
        (place ??= Promise.resolve(
          thread?.project && projects[owner] === undefined ? thread.project : projectOf(row, owner),
        ));
      if (history) {
        if (reader instanceof CopilotLog && row.repository) row.place = placeOf(row.repository);
        if (row.event)
          await history.observe(
            row,
            rowProject,
            reader instanceof CopilotLog ? reader.session : undefined,
          );
        if (reader instanceof CodexLog && (reader.helper || reader.unattended || automated)) {
          if (row.type === "user")
            await history.observe(
              { ...row, helper: reader.helper, unattended: reader.unattended || automated },
              rowProject,
            );
          continue;
        }
      }
      if (observe && !reader) {
        const time = row.sentAtMs ?? row.timestamp;
        const ms = new Date(time).getTime();
        if (historyStore && owner) {
          if (Number.isFinite(ms)) {
            if (pendingTitles.has(owner)) await flushTitle(owner, ms);
            previousTime.set(owner, ms);
          } else if (row.type === "custom-title" && typeof row.customTitle === "string") {
            if (!row.isCompactSummary) pendingTitles.set(owner, row);
            continue;
          }
        }
        if (
          (allows && !allows(owner, ms)) ||
          (acceptsContext && owner && !acceptsContext(owner, await rowProject(), time))
        ) {
          if (skippedCall && row.type === "assistant" && Array.isArray(row.message?.content))
            for (const block of row.message.content)
              if (block?.type === "tool_use" && block.id) await skippedCall(block.id);
          continue;
        }
        if (row.isCompactSummary) continue;
        await observe(row, rowProject);
        if (helper) continue;
      }
      if (automated) continue;
      const midTurn = reader instanceof CopilotLog && row.midTurn;
      if (reader instanceof CopilotLog && row.type === "assistant.turn_start") {
        // A tail may begin between calls, out of sight of the initiating prompt.
        if (row.newRun || (!start && beforeRun === undefined)) {
          beforeRun = said.length;
          runReply = latest;
          runEnd = end;
        }
        callReply = latest;
        callEnd = end;
        beforeCall = said.length;
        continue;
      }
      const beforeTurn = midTurn === "queued" ? beforeRun : beforeCall;
      if (start && end > from && midTurn && beforeTurn === undefined) count(UNSEEN);
      // A tail can miss the turn attribution, or part of a multi-item answer.
      if (start && end > from && reader instanceof CodexLog) count(UNSEEN);
      if (
        !(reader instanceof CodexLog) &&
        allows &&
        !allows(
          row.forkedFrom?.sessionId ?? row.sessionId,
          new Date(row.sentAtMs ?? row.timestamp).getTime(),
        )
      )
        continue;
      if (typeof row.permissionMode === "string") mode = row.permissionMode;

      if (row.type === "custom-title" && typeof row.customTitle === "string") {
        title = row.customTitle.toWellFormed().trim() || undefined;
        continue;
      }
      if (row.type === "pr-link" && typeof row.prRepository === "string") {
        const address: string = row.prRepository;
        if (projectName(address)) work(() => named(address));
        continue;
      }

      if (row.type === "assistant") {
        const blocks: Row[] = Array.isArray(row.message?.content) ? row.message.content : [];
        let source: Source | undefined;
        if (historyStore) {
          if (reader) {
            source = await context(row);
            if (!source) continue;
          } else {
            const project = await rowProject();
            source = { sourceSession: owner, projects: project ? [project] : undefined };
          }
        }
        if (
          historyStore &&
          blocks.some(
            (block) =>
              block?.type === "tool_use" &&
              block.name === "AskUserQuestion" &&
              typeof block.id === "string",
          )
        )
          dialogs.clear();
        if (!dialogs.size) dialogPlaces.clear();
        for (const block of blocks)
          if (
            block?.type === "tool_use" &&
            block.name === "AskUserQuestion" &&
            typeof block.id === "string"
          ) {
            dialogs.set(block.id, { ...source, at: row.timestamp, model: row.message.model });
            if (begin !== undefined) dialogPlaces.set(block.id, [begin, end]);
          }
        if (historyStore) {
          const value = statement(row);
          if (value) latest = { ...value, ...source };
          continue;
        }
        for (const block of blocks) {
          if (block?.type !== "tool_use") continue;
          const { names, folders } = placesOf(block.input);
          for (const name of names) if (projectName(name)) work(() => named(name));
          if (byFolder) for (const folder of folders) work(await placeAt(folder));
        }
        const reply = statement(row);
        if (reply) said.push(reply);
        continue;
      }

      const queued = row.type === "attachment" && row.attachment?.type === "queued_command";
      const local = row.type === "system" && row.subtype === "local_command";
      if (!queued && !local && row.type !== "user") continue;
      /** The row, or in a message taken mid-turn the part that holds its marks. */
      const marks: Row = queued ? row.attachment : row;
      const content: Row = queued ? marks.prompt : local ? row.content : row.message?.content;
      if (typeof content !== "string" && !Array.isArray(content)) continue;

      if (reader instanceof CodexLog && row.legacyIds && end > from && hasLegacy) {
        for (const id of row.legacyIds) {
          if (await hasLegacy(`codex-${id}`)) continue prompts;
        }
      }
      const uuid: string = row.uuid;
      const session: string = row.forkedFrom?.sessionId ?? row.sessionId;
      const when = new Date(row.sentAtMs ?? row.timestamp);
      if (typeof uuid !== "string" || !uuid || !session || Number.isNaN(when.getTime())) {
        count("damaged rows");
        continue;
      }
      const saidAt = when.toISOString();
      const agent: string = reader ? row.agent : "claude-code";
      const base = {
        id: `${reader ? agent : "claude"}-${uuid}`,
        kind: "message",
        saidAt,
        session,
        agent,
      } as const;
      const wordsForRow = (content: Row) => {
        const matches = useOriginal && ((text: string) => useOriginal(base.id, text));
        if (matches) {
          const original = wordsOf(content, true, !reader, matches);
          if (matches(original.body.text)) return original;
        }
        return wordsOf(content, false, !reader, matches, historyStore);
      };
      const pointer: string = reader ? row.pointer : `Claude Code session ${session}, row ${uuid}`;
      let answerSource: Source | undefined;
      /** Undefined for a copy, in a resumed or forked session, of a message already found. */
      const once = async (
        message: Omit<NewMessage, "kind" | "saidAt" | "session" | "agent">,
        way: Way,
        terminal = false,
        typed = message.text,
      ): Promise<Found | undefined> => {
        if (end <= from || (withoutCopied && row.forkedFrom)) return undefined;
        if (saidAt < since) return void count("older, left out");
        if (seen.has(message.id)) return void count("copies");
        if (!historyStore) seen.add(message.id);
        if (notMine?.(typed)) return void count("written by a script");
        if (terminal && withoutTerminal) return void count("terminal, left out");
        const project = await rowProject();
        const worked: string[] = [];
        for (const place of places) worked.push(await place()); // one after another: each asks its host
        const here = new Set([project, ...worked]);
        const former = [...renamed]
          .filter(([, now]) => here.has(now))
          .map(([was, now]) => ({ was, now }));
        const evidence = {
          ...(project && { project }),
          ...((thread?.title || title) && { title: thread?.title || title }),
          ...(mode && { mode }),
          ...(worked.length && { worked: mostUsed(worked) }),
          ...(former.length && { renamed: former }),
        };
        const aliases = history && reader instanceof CodexLog && (row.historyIds ?? row.legacyIds);
        return {
          message: { ...base, ...message, ...evidence },
          ...(historyStore &&
            answerSource?.earliest !== undefined && { answeringStart: answerSource.earliest }),
          ...(answerSource?.projects && { answeringProjects: answerSource.projects }),
          ...(answerSource?.sourceSession && { answeringSession: answerSource.sourceSession }),
          way,
          terminal,
          ...(history && { cwd: row.cwd, place: row.place }),
          ...(aliases && { legacyIds: aliases.map((id: string) => "codex-" + id) }),
        };
      };

      const answered =
        Array.isArray(content) &&
        content.find(
          (part) => part?.type === "tool_result" && typeof part.tool_use_id === "string",
        );
      if (answered) {
        const result = row.toolUseResult;
        let dialog = dialogs.get(answered.tool_use_id);
        if (historyStore && !dialog && result?.answers && answered.tool_use_id)
          dialog = await earlier(end, saidAt, answered.tool_use_id);
        if (historyStore) dialogs.delete(answered.tool_use_id);
        if (historyStore) dialogPlaces.delete(answered.tool_use_id);
        if (!dialog) {
          if (result?.answers) count(UNSEEN); // it was asked before the part that is read
          continue;
        }
        if (!result?.answers || !Array.isArray(result.questions)) {
          count("dialogs dismissed");
          continue;
        }
        answerSource = dialog;
        for (const [at, question] of result.questions.entries()) {
          if (
            typeof question?.question !== "string" ||
            !Array.isArray(question.options) ||
            question.options.some((option: Row) => typeof option?.label !== "string")
          )
            continue;
          const notes = result.annotations?.[question.question]?.notes;
          const answers = [result.answers[question.question] ?? []]
            .flat()
            .filter((value) => typeof value === "string");
          const answer = [...answers.map((value) => dialogAnswer(question, value)), notes ?? []]
            .flat()
            .join("\n");
          if (!answer.trim()) {
            count("questions skipped");
            continue;
          }
          const id = `${base.id}-${at + 1}`;
          const original = [...answers, notes ?? []].flat().join("\n").toWellFormed();
          const { shorter: text, cut } = useOriginal?.(id, original)
            ? { shorter: original, cut: false }
            : pastes(answer.toWellFormed(), historyStore ? Infinity : PASTE);
          const found = await once(
            {
              id,
              text,
              ...(cut && { pointer }),
              ...answeringOf({ ...dialog, text: asked(question) }),
            },
            "dialog",
            false,
            answer,
          );
          if (found) yield found;
        }
        continue;
      }

      const recent =
        !midTurn || beforeTurn === undefined ? latest : midTurn === "queued" ? runReply : callReply;
      const before =
        reader instanceof CodexLog
          ? row.reply
          : historyStore
            ? recent && recent.at > saidAt
              ? await earlier(!midTurn ? end : midTurn === "queued" ? runEnd : callEnd, saidAt)
              : recent
            : said.findLast(
                ({ at }, index) =>
                  at <= saidAt && (!midTurn || beforeTurn === undefined || index < beforeTurn),
              );
      answerSource = before;
      const answering = before && answeringOf(before);
      const origin = marks.origin?.kind;
      if (row.isCompactSummary) {
        count("compaction summaries");
        continue;
      }
      if (origin !== undefined && origin !== "human") {
        count(`from ${origin}`);
        continue;
      }
      if (marks.isMeta) {
        count("written by Claude Code");
        continue;
      }

      // A command and a `!` have a form of their own and often no origin. A program's has the source.
      if (typeof content === "string" && (origin === "human" || row.promptSource !== "sdk")) {
        const input = claudeCommand(content);
        if (input) {
          const { command, shell, words } = input;
          if (!words.trim()) {
            count("commands with no words");
            continue;
          }
          const { typed, cut, body } = wordsForRow(
            `${shell === undefined ? command : "!"} ${words.trim()}`,
          );
          const message = { id: base.id, ...body, ...answering, ...(cut && { pointer }) };
          const way = shell === undefined ? "command" : "shell";
          const found = await once(message, way, !row.clientPlatform, typed);
          if (found) yield found;
          continue;
        }
      }
      if (origin === undefined) {
        if (!local) count(row.interruptedMessageId ? "interruptions" : "not marked as a person's");
        continue;
      }

      const { typed, cut, any, pasted, body } = wordsForRow(content);
      if (!any) {
        count("pictures or files alone");
        continue;
      }
      // The app's own buttons and notices, and suggestions the person picked: no mark tells them apart.
      // A paste is not typed either, but the person chose it.
      if (marks.textNotTyped && !pasted) {
        count("marked as not typed");
        continue;
      }
      const terminal =
        row.promptSource === "typed" ||
        (row.promptSource === "queued" && !row.queueSkipSlashCommands);
      const message = { id: base.id, ...body, ...answering, ...(cut && { pointer }) };
      const found = await once(message, queued ? "mid-turn" : "typed", terminal, typed);
      if (found) yield found;
    }
    for (const session of pendingTitles.keys()) await flushTitle(session);
  }
  // The feeder keeps this map across scans and removes addresses as they recover.
  if (!shared) for (const project of known.unanswered.values()) onGitHub?.(project, undefined);
}

// Normalize before the history observer and the decision reader split.
function automatedT3(
  row: Row,
  thread: T3Thread | undefined,
  t3Prompt: ReturnType<typeof t3Prompts>,
  codex: boolean,
  helper: boolean,
  waiting: () => void,
) {
  const input =
    row.type === "attachment" && row.attachment?.type === "queued_command" ? row.attachment : row;
  if ((input !== row || row.type === "user") && !input.isMeta && !row.isCompactSummary) {
    const content = input === row ? row.message?.content : input.prompt;
    const blocks = Array.isArray(content)
      ? content.filter((b) => b?.type === "text" && typeof b.text === "string")
      : [];
    const raw = typeof content === "string" ? content : blocks.map((b) => b.text).join("\n");
    if (raw) {
      const command = !codex && typeof content === "string" ? claudeCommand(raw) : undefined;
      const lookup = command?.command
        ? [command.command, command.words.trim()].join(" ").trim()
        : raw;
      const prompt = t3Prompt(thread, lookup, row.sentAtMs ?? row.timestamp);
      if (prompt.text !== lookup) {
        if (input !== row && typeof content === "string") input.prompt = prompt.text;
        else if (typeof content === "string") row.message.content = prompt.text;
        else {
          let left = raw.length - prompt.text.length;
          for (const block of blocks) {
            const length = block.text.length;
            block.text = block.text.slice(left);
            left -= length + 1;
            if (left <= 0) break;
          }
        }
      }
      const human = prompt.typed ?? (codex && row.userTurn);
      if (prompt.typed === undefined && !human && !helper) waiting();
      if (human && !helper) input.origin = { kind: "human" };
      else return true;
    }
  }

  return false;
}

export function unattendedClaude(row: Row): boolean {
  return (
    row.origin?.kind !== "human" &&
    (row.promptSource === "sdk" || !!row.isNonInteractiveSession || !!row.isNonInteractive)
  );
}

function claudeCommand(content: string) {
  const name =
    /^\s*(?:<command-message>.*?<\/command-message>\s*)?<command-name>(.*?)<\/command-name>/s;
  const command = name.exec(content)?.[1];
  const shell = /^\s*<bash-input>(.*?)<\/bash-input>\s*$/s.exec(content)?.[1];
  if (command === undefined && shell === undefined) return;
  const words = shell ?? /<command-args>(.*)<\/command-args>/s.exec(content)?.[1] ?? "";
  return { command, shell, words };
}

// A T3 Code thread can change provider. Look for a human prompt in this
// native log, not just anywhere in the app thread. Retry provisional runs
// from the beginning, even when only the projection has changed.
export async function t3Evidence(
  path: string,
  session: string,
  t3Sessions?: Map<string, T3Thread>,
): Promise<RunEvidence> {
  for await (const { message } of find(
    [{ path, from: 0, start: 0 }],
    { byFolder: false, t3Sessions },
    () => {},
  ))
    if (message.session === session) return { interactive: true };
  return { interactive: false, offset: 0 };
}

/** Only provisional answers need a cursor. A human settles Claude, a script settles Copilot. */
export type RunEvidence = { interactive?: boolean; offset?: number; pilotStart?: string };

export async function interactiveRun(
  path: string,
  session: string,
  previous?: RunEvidence,
): Promise<RunEvidence> {
  const size = (await stat(path)).size;
  if (previous?.offset !== undefined && size < previous.offset) previous = undefined;
  let { interactive, offset = 0, pilotStart } = previous ?? {};
  if (previous && offset === size) return previous;
  let pilot = pilotStart ? new CopilotLog({ sessionId: session }, pilotStart) : undefined;
  for await (const { line, end, whole } of lines(path, offset, false, 16384)) {
    if (whole) offset = end;
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row) continue;
    if (row.type === "session_meta") {
      const meta = row.payload;
      if (meta?.id !== session) return {};
      const reader = new CodexLog(meta, true);
      if (reader.t3 && !reader.helper && !reader.unattended) return t3Evidence(path, session);
      return { interactive: !reader.unattended && !reader.helper && reader.session === session };
    }
    if (row.type === "session.start") {
      pilot = new CopilotLog(row.data, row.timestamp);
      if (pilot.session !== session || !Number.isFinite(pilot.started)) return {};
      pilotStart = new Date(pilot.started).toISOString();
      continue;
    }
    if (pilot) {
      if (row.type !== "user.message" || !(Date.parse(row.timestamp) > pilot.started)) continue;
      if (pilot.row(row, end)?.type === "user") interactive = true;
      const data = row.data;
      if (
        unattendedPrompt(data) &&
        !row.agentId &&
        !row.checkpoint &&
        row.id &&
        typeof data.content === "string" &&
        data.content.trim() &&
        !data.agentAuthored &&
        !data.isAutopilotContinuation &&
        data.hasSubmittedTask !== false &&
        (data.source === undefined || data.source === "user")
      )
        return { interactive: false };
      continue;
    }
    if (row.sessionId !== session || row.forkedFrom?.sessionId || row.isSidechain) continue;
    if (row.entrypoint === "t3-code") return t3Evidence(path, session);
    if (unattendedClaude(row)) {
      interactive = false;
      continue;
    }
    if (row.type !== "user" || row.isMeta || row.isCompactSummary) continue;
    const content = row.message?.content;
    if (
      row.origin?.kind === "human" ||
      row.promptSource === "typed" ||
      row.isNonInteractiveSession === false ||
      row.isNonInteractive === false ||
      (row.origin?.kind === undefined &&
        typeof content === "string" &&
        claudeCommand(content)?.words.trim())
    )
      return { interactive: true };
  }
  return { interactive, offset, pilotStart };
}

/** Of which session a session is a copy, and until when it is the same. */
export type CopyOf = Pick<Copy, "session" | "of" | "until">;

/**
 * The log names its original in a rollout header, a Copilot fork event or copied Claude rows.
 */
export const copyIn = async (path: string) => (await copiedInto(path)).copy;

function forkNotice(row: Row) {
  return row?.type === "session.info" && row.data?.infoType === "fork";
}

// A copied marker can describe an earlier fork. Only its destination knows it as a direct parent.
function copilotFork(message: unknown) {
  if (typeof message !== "string") return;
  const [, of, own] = /^Forked from ".*" \(([^()]+)\) as ".*" \(([^()]+)\)\.$/s.exec(message) ?? [];
  if (isSessionId(of) && isSessionId(own) && of !== own) return { of, own };
}

async function copilotHeader(path: string, session: string) {
  const parent = await parentLog(path, session);
  if (!parent) return;
  const header = await readerAt(parent).catch((error) => {
    if (!unavailableFolder(error)) throw error;
  });
  if (header instanceof CopilotLog && header.session === session) return header;
}

async function sharedTime(path: string, reader: CodexLog) {
  for await (const parent of rolloutHistory(path, reader)) {
    // Edits point back into the fork itself until we reach the original session.
    if (parent.reader.session !== reader.session) return timeAt(parent.path, parent.end);
  }
}

// Start near the boundary so finding the shared time rarely needs the whole rollout.
async function timeAt(parent: string, end: number) {
  for (let size = 4096; ; size *= 2) {
    const start = Math.max(0, end - size);
    for await (const part of lines(parent, start)) {
      if (part.end > end) return;
      if (part.end !== end) continue;
      try {
        const time = Date.parse(JSON.parse(part.line)?.timestamp);
        if (Number.isFinite(time)) return time;
      } catch {
        // The first line in the window may be incomplete.
      }
      break;
    }
    if (!start) return;
  }
}

/** The same, with whether the session has rows of its own yet. Until then more can be copied. */
export async function copiedInto(
  path: string,
): Promise<{ copy: CopyOf | undefined; own: boolean }> {
  if (basename(path) === "transcript_full.jsonl") {
    const { antigravityCopy } = await import("./antigravity-entries.ts");
    const result = await antigravityCopy(path);
    if (result) return result;
  }
  let copy: CopyOf | undefined;
  let marker: { of: string; until: string } | undefined;
  let pilot: string | undefined;
  let own = false;
  let started = Number.NaN;
  let until: string | undefined;
  for await (const { line } of lines(path, 0)) {
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    for (const agent of searchAgents)
      if (agent.matches(row)) return { copy: agent.copy(row), own: true };
    if (row?.type === "session_meta") {
      const meta = row.payload;
      const session = meta?.id;
      const of = meta?.forked_from_id;
      if (isSessionId(session) && isSessionId(of) && session !== of) {
        const shared = await sharedTime(path, new CodexLog(meta)).catch((error) => {
          if (!unavailableFolder(error)) throw error;
        });
        const time = new Date(shared ?? meta.timestamp ?? row.timestamp);
        if (Number.isFinite(time.getTime())) copy = { session, of, until: time.toISOString() };
      }
      return { copy, own: true };
    }
    if (row?.type === "session.start" && !pilot) {
      pilot = row.data?.sessionId;
      started = Date.parse(row.timestamp);
      if (!isSessionId(pilot)) return { copy, own: true };
      continue;
    }
    if (pilot) {
      const time = Date.parse(row?.timestamp);
      if (forkNotice(row)) {
        const fork = copilotFork(row.data.message);
        if (fork?.own === pilot) marker = { of: fork.of, until: until ?? row.timestamp };
      } else if (time > started) {
        own = true;
        break;
      }
      if (Number.isFinite(time)) until = new Date(time).toISOString();
      continue;
    }

    if (!row?.uuid) continue; // about the session, and not a part of it
    const { sessionId: session, forkedFrom, timestamp } = row;
    if (!forkedFrom?.sessionId) return { copy, own: true };
    const time = new Date(timestamp);
    if (session && !Number.isNaN(time.getTime()))
      copy = { session, of: forkedFrom.sessionId, until: time.toISOString() };
  }
  if (pilot && marker && Number.isFinite(Date.parse(marker.until))) {
    copy = { session: pilot, of: marker.of, until: new Date(marker.until).toISOString() };
  }
  return { copy, own };
}

/** Every message in the folders of logs, redacted, in the order of the files. */
export async function* readLogs(
  folders: string[],
  redact: Redact,
  options: LogOptions = {},
): AsyncGenerator<NewMessage> {
  for await (const { message } of find(await wholeFiles(folders), options, () => {}))
    yield await redact(message);
}

/**
 * The messages in the folders, oldest first, or only the `limit` newest. They are not redacted: give
 * them to nothing but the record.
 */
export async function messagesIn(
  folders: string[],
  { limit, ...options }: LogOptions & { limit?: number | undefined } = {},
): Promise<NewMessage[]> {
  const messages: NewMessage[] = [];
  for await (const { message } of find(await wholeFiles(folders), options, () => {}))
    messages.push(message);
  messages.sort(inOrder);
  return limit === undefined ? messages : messages.slice(Math.max(0, messages.length - limit));
}

const WAITING_T3 = "waiting for T3 Code";
const UNSEEN = "answers to a question out of sight";

/**
 * The messages in one log that were not whole in its first `from` bytes, in their order. They are
 * not redacted, and those copied from another log are left out. A last row that is still being written
 * is left for the next time.
 *
 * Most often there are none, so it first reads just what is new and a little before. Then it goes
 * back until it has what each message answers. The session's title stands every so often in a log.
 */
export async function messagesAfter(
  path: string,
  from: number,
  options: Pick<LogOptions, "withoutTerminal" | "allows" | "notMine" | "known"> = {},
  confirmed?: (end: number, retry?: number) => void,
): Promise<NewMessage[]> {
  const only = { ...options, byFolder: false, withoutCopied: true };
  if (basename(path) === "transcript_full.jsonl") {
    let retry: number | undefined;
    const { messages, end } = await messagesFrom(path, from, {
      ...only,
      awaitingTerminal: (offset) => {
        retry = offset;
      },
    });
    confirmed?.(end, retry);
    return messages;
  }
  for (let back = 1 << 16; ; back *= 16) {
    const start = Math.max(0, from - back);
    const messages: NewMessage[] = [];
    let unseen = false;
    let waiting = false;
    const count: Count = (what) => {
      unseen ||= what === UNSEEN;
      waiting ||= what === WAITING_T3;
    };
    for await (const { message } of find([{ path, from, start }], only, count))
      messages.push(message);
    if (waiting) confirmed?.(from);
    const whole = messages.every(({ title, answering }) => title && answering);
    if (start === 0 || (whole && !unseen)) return messages;
    // An untitled session is not worth reading a whole log for.
    if (back >= 1 << 20 && !unseen && messages.every(({ answering }) => answering)) return messages;
  }
}

/**
 * The messages in one log that were not whole in its first `from` bytes, as a reading of the whole
 * log gives them, and the byte after its last whole row. They are not redacted.
 *
 * What a session works on and what a message answers can stand anywhere before it. But most of what a
 * log grows by has no message, and then only that part is read.
 */
export async function messagesFrom(
  path: string,
  from: number,
  options: LogOptions = {},
  count: Count = () => {},
): Promise<{ messages: NewMessage[]; end: number }> {
  let end = from;
  const reached = (byte: number) => {
    end = byte;
  };
  if (from && basename(path) !== "transcript_full.jsonl") {
    let any = false;
    const count: Count = (what) => {
      any ||= what === UNSEEN || what === WAITING_T3;
    };
    const { withoutTerminal = false } = options;
    const part = find(
      [{ path, from, start: from }],
      { withoutTerminal, allows: options.allows, known: options.known, byFolder: false },
      count,
      reached,
    );
    for await (const _ of part) any = true;
    if (!any) return { messages: [], end };
  }
  const messages: NewMessage[] = [];
  let waiting = false;
  const tally: Count = (what) => {
    if (what === WAITING_T3) waiting = true;
    count(what);
  };
  for await (const { message } of find([{ path, from, start: 0 }], options, tally, reached))
    messages.push(message);
  return { messages, end: waiting ? from : end };
}

/**
 * The projects that a session is about: that of the folder it is in, and where it worked most near its
 * last message, as far as its log has that yet.
 */
export async function projectsOf(
  path: string | undefined,
  cwd: string | undefined,
  allows?: LogOptions["allows"],
  notMine?: LogOptions["notMine"],
): Promise<string[]> {
  const from = cwd && (await repositoryAt(cwd));
  const here = from && projectName(addressOf(from) ?? from);
  let last: NewMessage | undefined;
  // Most often the end of the log has a message, and a log can be long.
  for (let back = path ? 1 << 22 : 0; path && !last; back *= 16) {
    const start = Math.max(0, (await stat(path)).size - back);
    for await (const { message } of find(
      [{ path, from: start, start }],
      { allows, notMine },
      () => {},
    ))
      last = message;
    if (!start) break;
  }
  const all = [here || [], last?.project ?? [], last?.worked?.slice(0, 3) ?? []].flat();
  return [...new Set(all)];
}

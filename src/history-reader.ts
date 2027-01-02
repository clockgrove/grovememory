import type { T3Thread } from "./t3.ts";
/**
 * Reads one log at a time for the store, in a thread of its own: finds the entries, leaves out what
 * the switches, the limits and the helpers' parents say, and redacts the rest. What it sends to
 * the writer is redacted, and so nothing else ever reaches the disk.
 *
 * It reads under the rules it was given and names them on every batch. The writer takes a batch
 * only while those rules still hold.
 */
import { openCodeFailure, visitOpenCode, type Watermark } from "./opencode.ts";
import type { PiJob } from "./pi-roam.ts";
import { visitPi } from "./pi-roam-entries.ts";
import { hash } from "./history-info.ts";
export { hash } from "./history-info.ts";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type MessagePort, parentPort } from "node:worker_threads";
import { conversation, visitAntigravity, type Details } from "./antigravity-entries.ts";
import { searchAgents, type SearchHarness } from "./agents.ts";
import { visitClaude } from "./claude-entries.ts";
import { codexPart, codexTitles } from "./codex-entries.ts";
import { switches } from "./connect.ts";
import { copilotPart, titleOf } from "./copilot-entries.ts";
import type { Entry } from "./entries.ts";
import { findFormats, type Found } from "./formats.ts";
import { HistoryProjects, keptResult, memoryCall, type Result, visit } from "./history.ts";
import { Known, lines, type Resume } from "./logs.ts";
import { notMine } from "./not-mine.ts";
import { openRedactor } from "./open.ts";
import type { Redactor } from "./redact.ts";

/** The settings a reader works under. A change to any of these files changes the stamp. */
export const SETTINGS = ["switches", "not-mine", "key", "keep.txt", "keep-found.txt", "remove.txt"];
export async function settingsStamp(settings: string) {
  const parts = await Promise.all(
    SETTINGS.map((name) =>
      stat(join(settings, name), { bigint: true }).then(
        (info) => `${info.ino}/${info.size}/${info.ctimeNs}`,
        (error) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      ),
    ),
  );
  return parts.join(",");
}

/** What the store itself says to leave out, and what the owner chose for the service. */
export interface Rules {
  version: number;
  /** Which pass over the logs this is. */
  pass: number;
  settings: string;
  limits: [scope: string, until: string][];
  helpers: [child: string, parent: string][];
  /** Codex rollouts, where a helper's parent is looked up. */
  files: string[];
  projects?: Readonly<Record<string, string>> | undefined;
  withoutTerminal?: boolean | undefined;
}

export interface Job {
  projection?: { session: string; thread: T3Thread };
  job: number;
  path: string;
  details?: Details;
  pi?: PiJob;
  watermark?: Watermark;
  kind:
    | "opencode"
    | "pi-roam"
    | "antigravity"
    | "claude-code"
    | "codex"
    | "copilot"
    | SearchHarness
    | "codex-titles"
    | "copilot-title"
    | "unreadable";
  /** For a title: the log beside it, and when the file changed. */
  events?: string;
  modified?: number;
  /** For a Claude log that only grew: where to read on, and with what. */
  start?: number;
  resume?: ReaderState;
}

/** What reading on in a Claude log needs. It holds ids, times and places in the log, and no text. */
export interface ReaderState extends Resume {
  marked: string[];
  lastAt: string;
  titles: number;
}

export interface EntryOp {
  t: "entry";
  id: string;
  kind: Entry["kind"];
  harness: string;
  at: string;
  s: string;
  p: string;
  /** Left out by a switch or a limit: only its ids count. */
  excluded?: true;
  legacyIds?: string[];
  /** Absent when the writer said it has the entry. */
  text?: {
    session: string;
    project: string;
    helper: string;
    name: string;
    body: string;
    answering: string | null;
    answeringAt: string | null;
    /** When the oldest part of the reply was said: erasing before a day goes by this. */
    answeringStart: string | null;
    model: string | null;
    /** Where the reply it answers came from, as hashes: erasing that erases the reply. */
    answeringProjects: string | null;
    answeringSessionKey: string | null;
  };
  completion: string;
  automated: boolean;
  result?: ResultOp["result"];
}
export interface ResultOp {
  t: "result";
  id: string;
  s: string;
  p: string;
  result: { at: string; failed: boolean; answered: boolean; text?: string };
}
export type Op =
  | EntryOp
  | ResultOp
  | { t: "skip"; id: string }
  | { t: "mark"; s: string; harness: string }
  | { t: "copy"; child: string; parent: string }
  | { t: "link"; child: string; parent: string }
  | { t: "title"; s: string; harness: string; title: string; ord: string };

/** What the writer is asked before anything is redacted: 1 the entry's text, 2 the result's. */
export interface Ask {
  k: "e" | "r";
  id: string;
  kind?: Entry["kind"];
  result?: boolean;
}

export type ToReader =
  | { type: "rules"; rules: Rules }
  | { type: "read"; job: Job }
  | { type: "needs"; job: number; needs?: number[] };
export type FromReader =
  | { type: "ask"; job: number; version: number; asks: Ask[] }
  | { type: "ops"; job: number; version: number; stamp: string; ops: Op[] }
  | {
      type: "done";
      stamp: string;
      job: number;
      version: number;
      at?: number;
      state?: ReaderState;
      through?: number;
      watermark?: Watermark;
    }
  | { type: "dropped"; job: number }
  | { type: "skipped"; job: number }
  | { type: "failed"; job: number; problem?: `OpenCode ${string}` };

/** How much text a reader holds before it hands it over. It bounds a reader's memory, not speed. */
const BATCH = 4 << 20;

// Check keys and values before any escaping can split a private value.
export function inputFields(
  input: unknown,
  values: string[],
  formats: Map<number, Found[]>,
  label?: string,
  previous?: string,
) {
  if (Array.isArray(input)) {
    let before: string | undefined;
    for (const value of input) {
      inputFields(value, values, formats, label, before);
      before = typeof value === "string" ? value : undefined;
    }
  } else if (input && typeof input === "object") {
    const name = "name" in input && typeof input.name === "string" ? input.name : undefined;
    for (const [key, value] of Object.entries(input)) {
      values.push(key);
      inputFields(value, values, formats, key === "value" && name ? name : key);
    }
  } else if (input !== undefined) {
    const text = String(input);
    // The command detector expects a space before the user/password option,
    // even when the tool omits the command name. Map offsets back to the
    // argument so a user:password pair keeps its username.
    for (const context of [label, previous, text.startsWith("-") ? "" : undefined]) {
      if (context === undefined) continue;
      const prefix = context ? " " + context + " " : " ";
      const hits = findFormats(prefix + text);
      const first = prefix.length + text.length - text.trimStart().length;
      if (context && hits.some((hit) => hit.type === "secret" && hit.start === first)) {
        // A label covers the argument even if punctuation ends a prose match.
        formats.set(values.length, [{ type: "secret", start: 0, end: text.length }]);
        break;
      }
      const colon = text.indexOf(":");
      if (
        colon >= 0 &&
        hits.some((hit) => hit.type === "secret" && hit.start === prefix.length + colon + 1)
      ) {
        formats.set(
          values.length,
          hits
            .filter((hit) => hit.start >= prefix.length)
            .map(({ type, start, end }) => ({
              type,
              start: start - prefix.length,
              end: end - prefix.length,
            })),
        );
      }
    }
    values.push(text);
  }
}

const sizeOf = (input: unknown): number =>
  typeof input === "string"
    ? input.length
    : input && typeof input === "object"
      ? Object.entries(input).reduce((sum, [key, value]) => sum + key.length + sizeOf(value), 0)
      : 8;

class Dropped extends Error {}

type Raw =
  | {
      t: "entry";
      entry: Entry;
      s: string;
      p: string;
      excluded: boolean;
      result?: Result;
      answeringProjects?: string[] | undefined;
      answeringSession?: string | undefined;
      answeringStart?: number | undefined;
    }
  | { t: "result"; id: string; result: Result; s: string; p: string }
  | Exclude<Op, EntryOp | ResultOp>;

export function serve(port: MessagePort) {
  let rules: Rules | undefined;
  let loaded:
    | Promise<{
        stamp: string;
        allows: (id: string, at?: number, through?: number) => boolean;
        switched: Map<string, string>;
        scripted: (text: string) => boolean;
        redactor: Redactor;
        limits: Map<string, string>;
        parents: Map<string, string[]>;
      }>
    | undefined;
  const keys = new Map<string, string>();
  const keyOf = (prefix: string, value: string) => {
    let key = keys.get(prefix + value);
    if (!key) keys.set(prefix + value, (key = prefix + hash(value)));
    return key;
  };
  const waiting = new Map<number, (needs: number[] | undefined) => void>();
  // Which repository a folder is in is asked once in a pass, not once for each log or change of rules.
  let known = new Known();
  let pass = 0;

  async function load(rules: Rules) {
    for (;;) {
      const stamp = await settingsStamp(rules.settings);
      const controls = await switches(rules.settings);
      const scripted = await notMine(rules.settings);
      const redactor = openRedactor({ GROVEMEMORY_CONFIG_DIR: rules.settings });
      await redactor.redact([""], { readNames: false });
      if (stamp !== (await settingsStamp(rules.settings))) continue;
      const switched = new Map<string, string>();
      for (const id of controls.ids()) switched.set("s" + hash(id), id);
      const parents = new Map<string, string[]>();
      for (const [child, parent] of rules.helpers)
        parents.set(child, [...(parents.get(child) ?? []), parent]);
      return {
        stamp,
        allows: controls.allows,
        switched,
        scripted,
        redactor,
        limits: new Map(rules.limits),
        parents,
      };
    }
  }

  async function read(job: Job) {
    const under = rules!;
    const { stamp, allows, switched, scripted, redactor, limits, parents } = await loaded!;
    const { version } = under;
    const send = (message: FromReader) => port.postMessage(message);
    if (job.kind === "unreadable") return send({ type: "done", stamp, job: job.job, version });
    const clean = async (value: string) =>
      (await redactor.redact([value], { readNames: false }))[0]!;

    const lineages = new Map<string, string[]>();
    function lineage(key: string) {
      let found = lineages.get(key);
      if (!found) {
        const seen = new Set<string>();
        const next = [...(parents.get(key) ?? [])];
        for (let id = next.pop(); id; id = next.pop()) {
          if (seen.has(id)) continue;
          seen.add(id);
          next.push(...(parents.get(id) ?? []));
        }
        lineages.set(key, (found = [...seen]));
      }
      return found;
    }
    const denied = (s: string, p: string, at: string) =>
      ["all", s, p].some((scope) => (limits.get(scope) ?? "") > at);
    function allowed(session: string, time: number, through?: number) {
      // Some rows of a log name no session: no switch is about them.
      if (typeof session !== "string") return true;
      if (!allows(session, time, through)) return false;
      for (const key of lineage(keyOf("s", session))) {
        const id = switched.get(key);
        if (id && !allows(id, time, through)) return false;
      }
      return true;
    }
    const limited = (s: string, p: string, at: string) =>
      denied(s, p, at) || lineage(s).some((key) => denied(key, p, at));

    if (job.kind === "codex-titles" || job.kind === "copilot-title") {
      const last = new Map<string, Op>();
      const modified = job.modified ?? 0;
      const title = async (session: string, harness: string, value: string, at = NaN) => {
        if (!allowed(session, Number.isFinite(at) ? at : Infinity)) return;
        if (!Number.isFinite(at) && !allowed(session, modified)) return;
        last.set(session, {
          t: "title",
          s: keyOf("s", session),
          harness,
          title: await clean(value),
          ord: new Date(Number.isFinite(at) ? at : modified).toISOString(),
        });
      };
      if (job.kind === "codex-titles") {
        for await (const row of codexTitles(dirname(job.path)))
          await title(row.session, "codex", row.title, row.at);
      } else {
        const name = await titleOf(dirname(job.path));
        if (name !== undefined)
          for await (const { line } of lines(job.events!, 0)) {
            let row;
            try {
              row = JSON.parse(line);
            } catch {
              continue;
            }
            if (row?.type !== "session.start") continue;
            if (typeof row.data?.sessionId === "string")
              await title(row.data.sessionId, "copilot", name);
            break;
          }
      }
      send({ type: "ops", job: job.job, version, stamp, ops: [...last.values()] });
      send({ type: "done", stamp, job: job.job, version });
      return;
    }

    let raw: Raw[] = [];
    let held = 0;
    /** Calls whose result has not come yet in this log. */
    const open = new Map<string, { item: Extract<Raw, { t: "entry" }>; size: number }>();
    let openSize = 0;
    const marked = new Set(job.resume?.marked);
    let lastAt = job.resume?.lastAt ?? "";
    let titleCount = job.resume?.titles ?? 0;
    const titles = new Map<string, { value: string; ord: string }>();
    const fallback = new HistoryProjects();

    async function flush() {
      if (!raw.length) return;
      const batch = raw;
      raw = [];
      held = 0;
      const asks: Ask[] = [];
      for (const item of batch) {
        if (item.t === "entry" && !item.excluded)
          asks.push({ k: "e", id: item.entry.id, kind: item.entry.kind, result: !!item.result });
        else if (item.t === "result") asks.push({ k: "r", id: item.id });
      }
      const needs = await new Promise<number[] | undefined>((resolve) => {
        waiting.set(job.job, resolve);
        send({ type: "ask", job: job.job, version, asks });
      });
      if (!needs) throw new Dropped();
      const ops: Op[] = [];
      let asked = 0;
      for (const item of batch) {
        if (item.t === "result") {
          const need = needs[asked++]!;
          const { at, failed, answered, text } = item.result;
          ops.push({
            t: "result",
            id: item.id,
            s: item.s,
            p: item.p,
            result: {
              at,
              failed,
              answered: !!answered,
              ...(need & 2 && { text: keptResult(await clean(text)) }),
            },
          });
        } else if (item.t === "entry") {
          const { entry, s, p } = item;
          const run = entry.kind === "run" ? entry : undefined;
          const completion =
            run && memoryCall(run.name, run.input, run.harness)
              ? "omit"
              : run?.name === "AskUserQuestion" ||
                  (run?.harness === "antigravity" && run.name === "ask_question")
                ? "dialog"
                : run?.harness === "codex" && run.name === "exec"
                  ? "exec"
                  : "keep";
          const op: EntryOp = {
            t: "entry",
            id: entry.id,
            kind: entry.kind,
            harness: entry.harness,
            at: entry.at,
            s,
            p,
            completion,
            automated: !!entry.unattended,
            ...(entry.kind === "typed" && entry.legacyIds && { legacyIds: entry.legacyIds }),
          };
          if (item.excluded) {
            ops.push({ ...op, excluded: true });
            continue;
          }
          const need = needs[asked++]!;
          if (need & 1) {
            const typed = entry.kind === "typed" ? entry : undefined;
            const reply =
              typed?.answeringAt && limited(s, p, typed.answeringAt) ? undefined : typed;
            const values = [
              entry.session,
              entry.project ?? "",
              entry.helper ?? "",
              run?.name ?? "",
              reply?.answering ?? "",
              reply?.model ?? "",
            ];
            const formats = new Map<number, Found[]>();
            if (entry.kind === "run") inputFields(entry.input, values, formats);
            else values.push(entry.text);
            const [session, project, helper, name, answering, model, ...body] =
              await redactor.redact(values, { readNames: false, formats });
            op.text = {
              session: session!,
              project: project!,
              helper: helper!,
              name: name!,
              body: body.join("\n"),
              answering: answering || null,
              answeringAt: reply?.answeringAt ?? null,
              answeringStart:
                reply && item.answeringStart !== undefined
                  ? new Date(item.answeringStart).toISOString()
                  : null,
              model: model || null,
              answeringProjects:
                reply && item.answeringProjects
                  ? JSON.stringify(item.answeringProjects.map((name) => keyOf("p", name)))
                  : null,
              answeringSessionKey:
                reply?.answering && item.answeringSession
                  ? keyOf("s", item.answeringSession)
                  : null,
            };
          }
          if (item.result) {
            const { at, failed, answered, text } = item.result;
            op.result = {
              at,
              failed,
              answered: !!answered,
              ...(need & 2 && {
                text: completion === "omit" ? "" : keptResult(await clean(text)),
              }),
            };
          }
          ops.push(op);
        } else ops.push(item);
      }
      send({ type: "ops", job: job.job, version, stamp, ops });
    }
    async function push(item: Raw, size: number) {
      raw.push(item);
      held += size;
      if (held >= BATCH) await flush();
    }

    let ended: { at: number; state: ReaderState } | undefined;
    const sink: Parameters<typeof visitClaude>[2] = {
      historyStore: true,
      fallback,
      title(session, value, time) {
        const at =
          time !== undefined && Number.isFinite(time) ? new Date(time).toISOString() : lastAt;
        titles.set(session, { value, ord: `${at}/${String(titleCount++).padStart(9, "0")}` });
      },
      async mark(session) {
        const s = keyOf("s", session);
        if (marked.has(s)) return;
        marked.add(s);
        await push({ t: "mark", s, harness: "claude-code" }, 0);
      },
      // A row counts as an unattended session's only by what this log has said so far.
      unattended: (session) => marked.has(keyOf("s", session)),
      async skippedCall(id) {
        await push({ t: "skip", id }, 0);
      },
      async entry(entry, location) {
        if (location && !entry.project && under.projects?.[entry.session] === undefined) {
          const project = await fallback.resolve(entry.session, location);
          if (project) entry.project = project;
        }
        if (entry.at > lastAt) lastAt = entry.at;
        const s = keyOf("s", entry.session);
        const p = keyOf("p", entry.project ?? "");
        const excluded = limited(s, p, entry.at) || !allowed(entry.session, Date.parse(entry.at));
        if (!excluded && entry.harness === "copilot" && entry.unattended)
          await push({ t: "mark", s, harness: "copilot" }, 0);
        if (entry.kind === "run" && excluded) return push({ t: "skip", id: entry.id }, 0);
        if (excluded) {
          if (entry.kind === "typed" && entry.legacyIds)
            await push({ t: "entry", entry, s, p, excluded }, 0);
          return;
        }
        const item = {
          t: "entry" as const,
          entry,
          s,
          p,
          excluded,
          answeringProjects: location?.answeringProjects,
          answeringSession: location?.answeringSession,
          answeringStart: location?.answeringStart,
        };
        if (entry.kind !== "run") return push(item, entry.text.length);
        // A log has each call once. Should it not, the first is handed over as it is.
        const earlier = open.get(entry.id);
        if (earlier) {
          openSize -= earlier.size;
          raw.push(earlier.item);
        }
        const size = sizeOf(entry.input) + entry.id.length + entry.name.length + 1;
        open.set(entry.id, { item, size });
        openSize += size;
        // Too many calls wait for a result: the oldest go as running, and the store joins them.
        while (openSize >= BATCH) {
          const [id, oldest] = open.entries().next().value!;
          open.delete(id);
          openSize -= oldest.size;
          await push(oldest.item, oldest.size);
        }
      },
      async result(id, result, location) {
        if (location && !result.project && under.projects?.[result.session] === undefined)
          result.project = await fallback.resolve(result.session, location);
        if (result.at > lastAt) lastAt = result.at;
        if (!allowed(result.session, Date.parse(result.at))) return;
        const s = keyOf("s", result.session);
        const p = keyOf("p", result.project ?? "");
        // A result past a limit completes nothing, also when its call is kept.
        if (limited(s, p, result.at)) return;
        const call = open.get(id);
        if (call) {
          open.delete(id);
          openSize -= call.size;
          return push({ ...call.item, result }, call.size + result.text.length);
        }
        await push({ t: "result", id, result, s, p }, result.text.length);
      },
    };
    const projection = job.projection;
    const filters = {
      t3Sessions: new Map(projection ? [[projection.session, projection.thread]] : []),
      projects: under.projects,
      withoutTerminal: under.withoutTerminal,
      known,
      notMine: scripted,
      allows: allowed,
      acceptsContext(session: string, project: string | undefined, at: string) {
        const time = new Date(at);
        return !limited(
          keyOf("s", session),
          keyOf("p", project ?? ""),
          Number.isFinite(time.getTime()) ? time.toISOString() : "",
        );
      },
    };
    const state = (resume: Resume): ReaderState => ({
      ...resume,
      marked: [...marked],
      lastAt,
      titles: titleCount,
    });
    let watermark: Watermark | undefined;
    if (job.kind === "opencode") {
      watermark = await visitOpenCode(
        job.path,
        job.watermark,
        sink,
        under.projects,
        (session, value, time) => {
          if (allowed(session, Infinity) && allowed(session, time))
            titles.set(session, { value, ord: new Date(time).toISOString() });
        },
        (session, parent, copy) => {
          raw.push({
            t: copy ? "copy" : "link",
            child: keyOf("s", session),
            parent: keyOf("s", parent),
          });
        },
      );
    } else if (job.kind === "pi-roam") {
      const names = await visitPi(job.path, job.pi!, sink);
      for (const [session, { value, at }] of names) {
        if (allowed(session, Infinity) && allowed(session, at))
          titles.set(session, { value, ord: new Date(at).toISOString() });
      }
    } else if (job.kind === "antigravity") {
      await visitAntigravity(job.path, job.details!, sink, filters);
    } else if (job.kind === "claude-code") {
      await visitClaude([job.path], filters, sink, {
        ended(at, resume) {
          ended = { at, state: state(resume) };
        },
        ...(job.resume && job.start && { start: job.start, from: job.start, resume: job.resume }),
      });
    } else if (job.kind !== "codex" && job.kind !== "copilot") {
      const agent = searchAgents.find((agent) => agent.harness === job.kind)!;
      await agent.visit(job.path, sink, filters);
    } else {
      const part = job.kind === "codex" ? codexPart(job.path, sink) : copilotPart(job.path, sink);
      const onHelper = (session: string, parent: string) =>
        void raw.push({ t: "link", child: keyOf("s", session), parent: keyOf("s", parent) });
      await visit(
        [{ ...part, history: { ...part.history, onHelper, files: under.files } }],
        filters,
        job.kind,
        sink,
      );
    }
    for (const call of open.values()) raw.push(call.item);
    open.clear();
    if (
      lastAt &&
      projection?.thread.title &&
      allowed(projection.session, Infinity) &&
      allowed(projection.session, Date.parse(lastAt))
    ) {
      titles.set(projection.session, { value: projection.thread.title, ord: lastAt + "/t3" });
    } else if (lastAt && job.details?.title && job.kind === "antigravity") {
      const { session } = conversation(job.path)!;
      if (allowed(session, Infinity) && allowed(session, Date.parse(lastAt)))
        raw.push({
          t: "title",
          s: keyOf("s", session),
          harness: job.kind,
          title: await clean(job.details.title),
          ord: lastAt,
        });
    }
    for (const [session, { value, ord }] of titles)
      raw.push({
        t: "title",
        s: keyOf("s", session),
        harness: job.kind,
        title: await clean(value),
        ord,
      });
    await flush();
    send({
      type: "done",
      stamp,
      job: job.job,
      version,
      ...(projection && { through: projection.thread.through }),
      ...(watermark && { watermark }),
      ...(ended && { at: ended.at, state: ended.state }),
    });
  }

  let queue = Promise.resolve();
  port.on("message", (message: ToReader) => {
    if (message.type === "rules") {
      rules = message.rules;
      if (rules.pass !== pass) {
        known = new Known();
        keys.clear();
      }
      pass = rules.pass;
      loaded = load(rules);
      loaded.catch(() => {});
    } else if (message.type === "needs") {
      const resolve = waiting.get(message.job);
      waiting.delete(message.job);
      resolve?.(message.needs);
    } else {
      const { job } = message;
      queue = queue.then(async () => {
        const version = rules!.version;
        const settings = loaded!;
        try {
          await read(job);
        } catch (error) {
          if (error instanceof Dropped) return port.postMessage({ type: "dropped", job: job.job });
          // A file failure belongs to this stamp. Settings failures still stop the pass.
          const { path, code, syscall } = error as NodeJS.ErrnoException;
          const ready = await settings.catch(() => undefined);
          if (ready && job.pi) return port.postMessage({ type: "skipped", job: job.job });
          if (ready && job.kind === "opencode")
            port.postMessage({ type: "failed", job: job.job, problem: openCodeFailure(error) });
          else if (
            ready &&
            (path === job.path ||
              (path && path === job.events) ||
              syscall === "read" ||
              code?.startsWith("ZSTD_error_"))
          )
            port.postMessage({ type: "done", stamp: ready.stamp, job: job.job, version });
          else port.postMessage({ type: "failed", job: job.job });
        }
      });
    }
  });
}

if (parentPort) serve(parentPort);

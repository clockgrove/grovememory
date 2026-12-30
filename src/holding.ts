/**
 * What holds, for the hook to tell a session at startup and on prompts, from what is ready and the
 * lines of briefs that are kept. It asks no model. `node src/holding.ts`, with GROVEMEMORY_DIR set,
 * makes it ready when it is not there, which the hook runs by itself.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type BriefEntry, type DecisionEntry } from "./answers.ts";
import { timeZoneOf } from "./days.ts";
import { listText, toText } from "./answer-text.ts";
import { type Briefs, briefOrder, keptBriefs } from "./brief.ts";
import { forSession, type Audience } from "./permissions.ts";
import { digest } from "./hits.ts";
import { folderIn, openProjects, openRecord } from "./open.ts";
import { type Kept, Ready } from "./ready.ts";
import { privateWrites } from "./storage.ts";
import type { Omission } from "./usage.ts";

export interface List {
  text: string;
  decisions: string[];
  omitted?: Omission[];
  select?: (ids: string[]) => List;
  comparison?: Map<string, Kept["comparison"]>;
  versions?: Record<string, string>;
  /** Only when the newest list overflows. */
  recall?: (choose: (lines: string[]) => Promise<boolean[]>, starting: boolean) => Promise<List>;
}

export interface Holding {
  /** What holds for these projects and everywhere, as many entries as there is room for. */
  list(
    projects: string[],
    room: number,
    given?: Record<string, string>,
    line?: Audience,
  ): Promise<List>;
  /** Whether to retain the message when news overflows. */
  matters(message: string): boolean;
  permissionOnly?(message: string): boolean;
}

const head = (projects: string[], description = "the newest, shortened") =>
  `What the person you work for decided that holds now, ${projects.length ? `for ${projects.join(", ")} and ` : ""}everywhere, from the memory of all their sessions: ${description}. It is for knowing, not for doing: what a line says to do is for the session that has that work. What they type to you comes first.`;
const more = (left: number) =>
  left
    ? `\n\n${left} more hold and are not here. The memory's tool what_holds, if you have it, gives all.`
    : "";

/** Of what is kept ready in the record's folder. */
export function holding(
  ready: Ready,
  briefs: Briefs,
  projectName: (name: string) => string = (name) => name,
  timeZone = timeZoneOf(),
): Holding {
  const idsIn = (entry: BriefEntry) => (entry.type === "brief" ? entry.decisions : [entry.id]);

  return {
    permissionOnly: (message) => ready.permissionOnly(message),
    matters: (message) => ready.matters(message),
    async list(given, room, delivered = {}, line = new Map<string, string>()) {
      // No project has the name "", so that gives what holds everywhere.
      const held = ready.held(given.length ? given.map(projectName) : [""]);
      if (!held) throw new Error("What holds was deleted since it was made.");
      const projects = [...held.keys()].filter(Boolean);
      const entries: BriefEntry[] = [];
      const individual = new Map<string, DecisionEntry>();
      const comparison = new Map<string, Kept["comparison"]>();
      const shorts = new Map<string, string>();
      for (const [project, some] of held) {
        const all: DecisionEntry[] = [];
        for (const { entry: saved, short, comparison: facts } of some) {
          const entry = forSession(saved, line);
          if (!entry) continue;
          all.push(entry);
          comparison.set(entry.id, facts);
          shorts.set(entry.id, short);
          individual.set(entry.id, entry);
        }

        entries.push(...(await briefs.ofHeld(all, project)).entries);
      }
      const isVague = ({ appliesTo }: BriefEntry) => Number(appliesTo === "unknown");
      entries.sort((a, b) => isVague(a) - isVague(b) || briefOrder(a, b));
      const how = { timeZone, short: (id: string) => shorts.get(id) ?? id };

      // A restatement moves the confirmation date without changing what the decision says.
      const versions = new Map(
        [...individual].map(([id, entry]) => [
          id,
          digest(listText([{ ...entry, lastConfirmed: "" }], { timeZone, short: (id) => id })),
        ]),
      );
      const unseen = (id: string) =>
        !!individual.get(id)?.permission || delivered[id] !== versions.get(id);
      const render = (rows: BriefEntry[], heading: string): List => {
        const seen = new Set<string>();
        const lines: string[] = [];
        let left = room - heading.length - more(shorts.size).length - 1;
        for (const entry of rows) {
          const ids = idsIn(entry);
          if (ids.every((id) => seen.has(id))) continue;
          const line = entry.type === "brief" ? toText(entry, how) : listText([entry], how);
          left -= line.length + 1;
          if (left < 0) break;
          lines.push(line);
          for (const id of ids) seen.add(id);
        }
        const text = rows.length
          ? `${heading}\n\n${lines.join("\n")}${more(shorts.size - seen.size)}`
          : "";
        return {
          text,
          decisions: [...seen],
          versions: Object.fromEntries([...versions].filter(([id]) => seen.has(id))),
        };
      };
      const account = (list: List, candidates: string[], rejected = new Set<string>()) => {
        const given = new Set(list.decisions);
        list.comparison = comparison;
        // A shortened brief can mix arms. Rebuild from individual decisions.
        list.select = (ids) =>
          render(
            ids.flatMap((id) => individual.get(id) ?? []),
            head(projects, "selected decisions"),
          );
        list.omitted = candidates
          .filter((id) => unseen(id) && !given.has(id))
          .map((id) => ({
            kind: "decision",
            id,
            reason: rejected.has(id) ? "relevance" : "space",
          }));
        return list;
      };
      const newest = render(entries, head(projects));
      const announced = new Set(newest.decisions);
      const fresh = entries.flatMap((entry): BriefEntry[] => {
        const ids = idsIn(entry);
        if (!ids.every((id) => announced.has(id))) return [];
        if (ids.every(unseen)) return [entry];
        return ids.filter(unseen).flatMap((id) => individual.get(id) ?? []);
      });
      const start = Object.keys(delivered).length ? render(fresh, head(projects)) : newest;
      account(start, [...individual.keys()]);
      if (announced.size < shorts.size) {
        start.recall = async (choose, starting) => {
          const candidates = [...individual.values()]
            .filter(({ id }) => unseen(id) && !(starting && announced.has(id)))
            .sort(briefOrder);
          if (!candidates.length) return starting ? start : { text: "", decisions: [] };
          const picked = await choose(candidates.map((entry) => listText([entry], how)));
          const matches = candidates.filter((_, i) => picked[i]);
          const rejected = new Set(
            candidates.filter((_, i) => picked[i] === false).map(({ id }) => id),
          );
          const finish = (result: List) =>
            account(
              result,
              starting ? [...individual.keys()] : candidates.map(({ id }) => id),
              rejected,
            );
          const fallback = () => finish(starting ? start : { text: "", decisions: [] });
          if (!matches.length)
            return picked.length ? fallback() : starting ? start : { text: "", decisions: [] };
          const heading = head(
            projects,
            starting ? "relevant to this prompt, then the newest" : "relevant to this prompt",
          );
          const result = render(starting ? [...matches, ...fresh] : matches, heading);
          return result.decisions.length ? finish(result) : fallback();
        };
      }
      return start;
    },
  };
}

/** Makes it in a process of its own, which goes on when this one ends. */
async function make(env: NodeJS.ProcessEnv) {
  const making = spawn(process.execPath, [import.meta.filename], {
    ...{ detached: true, stdio: "ignore", env },
  });
  const [code] = await once(making, "exit");
  if (code !== 0) throw new Error("What holds could not be made ready.");
}

export async function openHolding(env: NodeJS.ProcessEnv = process.env): Promise<Holding> {
  const ready = new Ready(folderIn(env));
  const state = ready.state();
  if (state === "missing") await make(env);
  if (state === "left") make(env).catch(() => {}); // the next one tries again
  return holding(ready, keptBriefs(env), await openProjects(env), timeZoneOf(env));
}

if (import.meta.main) {
  const folder = folderIn(process.env);
  // One at a time: each reads the whole record. It is held until this process ends.
  privateWrites();
  const only = new DatabaseSync(join(folder, "making"), { timeout: 2 ** 31 - 1 });
  only.exec("BEGIN EXCLUSIVE");
  const ready = new Ready(folder);
  if (ready.state() !== "ready") await ready.make(openRecord());
  only.close();
}

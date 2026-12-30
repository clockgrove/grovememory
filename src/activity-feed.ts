import type { Daily } from "./daily.ts";
import type { Event, Omission } from "./usage.ts";
import type { Decision, Item } from "./items.ts";
import type { Row } from "./page-data.ts";
import { byTime } from "./order.ts";
import { daysBefore } from "./days.ts";

export interface Delivery {
  at: string;
  session?: string;
  on: string;
  after?: string;
  ids: string[];
  named: string[];
  omitted?: Omission[];
  left?: number;
  search?: string;
  scores?: (number | null)[];
  keywordOnly?: number[];
  ms?: number;
}

/** Match across midnight before slicing the summaries into days. No record text goes into a day. */
export function deliveries(events: readonly Event[]) {
  const rows: Delivery[] = [];
  const calls = new Map<string, Delivery>();
  const lastHook = new Map<string, string>();
  const hooks = new Map<string, Delivery>();
  for (const e of events) {
    // A hook can finish without a delivery or a recorded message.
    if (e.kind === "health" && e.source === "hook" && e.session) lastHook.set(e.session, e.at);
    if (e.kind === "cited") {
      const id = e.decision ?? e.message;
      if (!id) continue;
      const row = e.call ? calls.get(e.call) : hooks.get(e.session + "/" + id);
      if (
        row &&
        (!row.session || row.session === e.session) &&
        row.ids.includes(id) &&
        !row.named.includes(id)
      )
        row.named.push(id);
      continue;
    }
    if (e.kind !== "told" && e.kind !== "searched" && e.kind !== "served") continue;
    const { at, session } = e;
    const base = { at, ...(session && { session }), named: [] };
    if (e.kind === "told") {
      const { on, omitted, left } = e;
      const ids = [...(e.decisions ?? []), ...e.messages];
      if (!ids.length && (on === "PostToolBatch" || (!left && !omitted?.length))) continue;
      const after = on === "UserPromptSubmit" && session && lastHook.get(session);
      const row = {
        ...base,
        on,
        ids,
        ...(after && { after }),
        ...(omitted?.length && { omitted }),
        ...(left && { left }),
      };
      rows.push(row);
      for (const id of ids) hooks.set(session + "/" + id, row);
      continue;
    }
    if (e.kind === "served" && e.tool === "search_memory") {
      const search = e.call && calls.get(e.call);
      if (search) search.ms = e.ms;
      continue;
    }
    let row: Delivery;
    if (e.kind === "searched") {
      const { hits, shown = hits, search, scores, keywordOnly } = e;
      // Grouping and paging can remove hits or add context without a score.
      const positions = shown.map((id) => hits.indexOf(id));
      row = {
        ...base,
        on: "search_memory",
        ids: shown,
        ...(search && { search }),
        ...(scores && { scores: positions.map((i) => scores[i] ?? null) }),
        ...(keywordOnly && {
          keywordOnly: positions.flatMap((i, j) => (keywordOnly.includes(i) ? [j] : [])),
        }),
      };
    } else {
      const ids = [...e.decisions, ...e.others];
      if (!ids.length) continue;
      row = { ...base, on: e.tool, ids, ms: e.ms };
    }
    rows.push(row);
    if (e.call) calls.set(e.call, row);
  }
  return rows;
}

export const filters = ["told", "named", "out", "search"] as const;
export type Filter = (typeof filters)[number];

function older(day: Daily): Delivery[] {
  const rows = day.told.map(
    ({ at, session, by, decisions, messages }): Delivery => ({
      at,
      ...(session && { session }),
      on: by,
      ids: [...decisions, ...messages],
      named: [],
    }),
  );
  for (const citation of day.used.cases) {
    const id = citation.decision ?? citation.message;
    if (!id) continue;
    const row = rows.findLast(
      (r) => r.session === citation.session && r.at <= citation.at && r.ids.includes(id),
    );
    if (row && !row.named.includes(id)) row.named.push(id);
  }
  return rows.filter((r) => r.ids.length || r.on === "search_memory");
}

export function feedPage(
  days: Daily[],
  today: string,
  items: readonly Item[],
  name: (id: string) => string,
  decision: (id: string) => Decision | undefined,
  describe: (item: Decision) => Row,
  only?: Filter,
  before?: string,
) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const counts = { told: 0, named: 0, out: 0, search: 0 };
  const weekly = new Map<string, { told: number; named: number }>();
  const week = daysBefore(today, 6);
  // Summaries are oldest first. Walk backwards, keeping only a page and one lookahead.
  const page = [];
  let waiting = Boolean(before);
  const limit = 50;
  for (const day of days.toReversed()) {
    if (day.day < week && page.length > limit) break;
    const rows = day.feed ?? older(day);
    if (day.day >= week) {
      for (const { ids, named } of rows) {
        for (const id of ids) {
          const current = decision(id);
          if (!current) continue;
          let total = weekly.get(current.id);
          if (!total) {
            total = { told: 0, named: 0 };
            weekly.set(current.id, total);
          }
          total.told++;
          if (named.includes(id)) total.named++;
        }
      }
    }
    // Once the page is full, earlier days contribute only to the weekly ranking.
    if (page.length > limit) continue;
    for (const [index, row] of Array.from(rows.entries()).sort(
      ([i, a], [j, b]) => byTime(b, a) || j - i,
    )) {
      const { ids, named, omitted = [], left = 0, on } = row;
      const out =
        omitted.length +
        Math.max(
          0,
          left - omitted.filter((o) => o.kind === "message" && o.reason === "space").length,
        );
      const n = {
        told: ids.length,
        named: named.length,
        out,
        search: Number(on === "search_memory"),
      };
      if (day.day === today) for (const key of filters) counts[key] += n[key];
      if (page.length > limit) continue;
      const id = day.day + "-" + index;
      if (waiting) {
        if (id === before) waiting = false;
      } else if (!only || n[only]) page.push({ row, day: day.day, id, out, at: row.at });
    }
  }
  const more = page.length > limit;
  if (more) page.pop();
  const decisions: Record<string, Row> = Object.create(null);
  function subject(id: string) {
    const item = byId.get(id);
    const current = decision(id);
    const detail = current && (decisions[id] ?? describe(current));
    if (detail) decisions[id] = detail;
    return {
      id,
      text:
        detail?.sentence ??
        (item?.kind === "message" || item?.kind === "note" ? item.text : "No longer available"),
    };
  }
  const messages = Map.groupBy(
    items.filter((i) => i.kind === "message").sort((a, b) => a.saidAt.localeCompare(b.saidAt)),
    (m) => m.session,
  );
  const entries = page.map(({ row, day, id, out, at }) => {
    const { session, on, ids, named, omitted = [], scores, keywordOnly } = row;
    const prompt =
      on === "UserPromptSubmit" && session
        ? messages
            .get(session)
            ?.findLast((m) => m.saidAt <= at && (!row.after || m.saidAt > row.after))?.text
        : undefined;
    const given = ids
      .map((key, i) => ({
        ...subject(key),
        named: named.includes(key),
        score: scores?.[i] ?? undefined,
        keyword: keywordOnly?.includes(i),
      }))
      .sort((a, b) => Number(b.named) - Number(a.named));
    return {
      id,
      at,
      day,
      on,
      session: session ? name(session) : "Unknown session",
      prompt,
      ms: row.ms,
      search: row.search,
      query: row.search ? undefined : (null as string | null),
      given,
      out,
      omitted: omitted.map((o) => ({ ...subject(o.id), reason: o.reason })),
    };
  });
  const most = [...weekly]
    .sort((a, b) => b[1].told - a[1].told)
    .slice(0, 4)
    .map(([id, n]) => ({ ...subject(id), ...n }));
  return {
    counts,
    entries,
    decisions,
    most,
    today,
    yesterday: daysBefore(today, 1),
    next: more ? page.at(-1)?.id : undefined,
  };
}

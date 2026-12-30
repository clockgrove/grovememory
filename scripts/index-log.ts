/**
 * Says how the server's calls to its search index went, from the lines that `src/index-calls.ts`
 * writes to the Worker's log: how many there were, saves that took long, errors and restarts.
 *
 *     node scripts/index-log.ts [--from <time>] [--to <time>]
 *
 * It takes the last 24 hours when no time is given, and 7 days at most, as long as Cloudflare keeps
 * them. It takes CLOUDFLARE_API_TOKEN, with the permission "Workers Observability: Read".
 */
import { parseArgs } from "node:util";
import { AuthenticationError } from "cloudflare";
import { SetupError } from "../src/failure.ts";
import { INDEX_CALL, type IndexCall } from "../src/index-calls.ts";
import { type Account, isRefused, main, signIn, WORKER } from "./cloudflare.ts";

const DAY = 24 * 60 * 60 * 1000;
/** A save that takes longer is listed. */
const SLOW_MS = 15_000;
/** The most lines that Cloudflare gives at once. */
const AT_ONCE = 2000;

interface Period {
  from: number;
  to: number;
}

/** The calls in the order that they ended in, and whether Cloudflare gave only a sample of them. */
export async function readCalls({ cf, in: account }: Account, timeframe: Period) {
  const found = new Map<string, IndexCall>();
  const is = (key: string, value: string) =>
    ({ key, operation: "eq", type: "string", value }) as const;
  let isSample = false;
  for (let offset: string | undefined; ; ) {
    const { events, statistics } = await cf.workers.observability.telemetry
      .query({
        ...{ ...account, queryId: "index-calls", dry: true, view: "events", limit: AT_ONCE },
        timeframe,
        parameters: { filters: [is("$metadata.service", WORKER), is("event", INDEX_CALL)] },
        ...(offset && { offset, offsetDirection: "next" }),
      })
      .catch((error) => {
        if (!isRefused(error) && !(error instanceof AuthenticationError)) throw error;
        throw new SetupError('The token lacks "Workers Observability: Read".');
      });
    const before = found.size;
    for (const { $metadata, source } of events?.events ?? []) {
      const call = typeof source === "string" ? JSON.parse(source) : source;
      found.set($metadata.id, call as IndexCall);
      offset = $metadata.id;
    }
    isSample ||= (statistics?.abr_level ?? 1) > 1;
    if (found.size === before) break;
  }
  const end = ({ at, ms }: IndexCall) => Date.parse(at) + ms;
  return { calls: [...found.values()].sort((a, b) => end(a) - end(b)), isSample };
}

/** The first answer after each restart, with how many there were since the one before. */
export function restartsIn(calls: readonly IndexCall[]) {
  const found: { at: string; times: number }[] = [];
  let last: number | undefined;
  for (const { at, restarts } of calls) {
    if (restarts === undefined) continue;
    // A new version of the server counts from 0 again.
    const times = last === undefined ? 0 : restarts < last ? restarts : restarts - last;
    if (times) found.push({ at, times });
    last = restarts;
  }
  return found;
}

const seconds = (ms = 0) => `${(ms / 1000).toFixed(1)} s`;
const lineOf = ({ at, operation, ms, status, code, timing, requestId }: IndexCall) =>
  [at, operation, seconds(ms), status ?? "no answer", code, requestId, timing]
    .filter((part) => part !== undefined)
    .join("  ");

export function reportOf(calls: readonly IndexCall[]): string[] {
  const slow = calls.filter(({ operation, ms }) => operation === "put" && ms > SLOW_MS);
  const failed = calls.filter(({ code, status = 0 }) => code || status >= 400);
  const restarts = restartsIn(calls);
  const count = (codes: Map<string, IndexCall[]>) =>
    [...codes].map(([code, { length }]) => `${code} ${length}`).join(", ");
  const byCode = Map.groupBy(failed, ({ code, status }) => code ?? `status ${status}`);
  return [
    `Calls: ${calls.length}`,
    ...[...Map.groupBy(calls, ({ operation }) => operation)].map(([operation, all]) => {
      const times = all.map(({ ms }) => ms).sort((a, b) => a - b);
      const median = seconds(times[Math.floor(times.length / 2)]);
      return `  ${operation}: ${all.length}, median ${median}, longest ${seconds(times.at(-1))}`;
    }),
    `Saves over ${seconds(SLOW_MS)}: ${slow.length}`,
    ...slow.map((call) => `  ${lineOf(call)}`),
    `Errors: ${failed.length}${failed.length ? ` (${count(byCode)})` : ""}`,
    ...failed.map((call) => `  ${lineOf(call)}`),
    `Restarts of the server: ${restarts.reduce((sum, { times }) => sum + times, 0)}`,
    ...restarts.map(({ at, times }) => `  ${times} before ${at}`),
  ];
}

/** The time that an option names, in milliseconds. */
function timeOf(option: string, none: number): number {
  const time = option ? Date.parse(option) : none;
  if (Number.isNaN(time))
    throw new SetupError(`${option} is not a time, such as 2030-01-31T08:00.`);
  return time;
}

if (import.meta.main)
  await main(async () => {
    const text = { type: "string", default: "" } as const;
    const { values } = parseArgs({ options: { from: text, to: text } });
    const to = timeOf(values.to, Date.now());
    const from = timeOf(values.from, to - DAY);
    if (from >= to || to - from > 7 * DAY)
      throw new SetupError("The period must end after it begins, and have 7 days at most.");
    const { calls, isSample } = await readCalls(await signIn(process.env), { from, to });
    console.log(`From ${new Date(from).toISOString()} to ${new Date(to).toISOString()}`);
    if (isSample) console.log("Cloudflare gave only a sample. A shorter period has all calls.");
    for (const line of reportOf(calls)) console.log(line);
  });

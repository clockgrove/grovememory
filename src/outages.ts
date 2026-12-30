import { dayIn } from "./days.ts";
import type { Event } from "./usage.ts";

export interface Outage {
  source: string;
  where: string;
  why: string;
  count: number;
  start: string;
  end?: string;
}

/** Usage supplies events in time order. Each summary carries outages across midnight
 * so updating only today also records the end of an earlier outage. */
export function outagesOf(events: Event[], zone: string) {
  const open = new Map<string, Outage>();
  const all: Outage[] = [];
  for (const event of events) {
    const { source, at } = event;
    const attempt = (where: string, why?: string, count = 1) => {
      const key = source + "/" + where;
      const current = open.get(key);
      if (!why) {
        if (current) current.end = at;
        open.delete(key);
      } else if (current) {
        current.count += count;
        current.why = why;
      } else {
        const outage = { source, where, why, count, start: at };
        open.set(key, outage);
        all.push(outage);
      }
    };
    switch (event.kind) {
      case "failure":
        if (event.tracked) attempt(event.where, event.why);
        break;
      case "health":
        if (event.completed) attempt(event.completed);
        break;
      case "served":
        attempt(event.tool);
        break;
      case "hook_charge":
        if (event.saved) attempt("hook_spending");
        break;
      case "dream_step": {
        if (!event.tracked) break;
        const failed = Object.entries(event.failed).filter(([, count]) => count > 0);
        for (const [why, count] of failed) attempt(event.step, why, count);
        // Stopped runs also report steps they never reached.
        if (!failed.length && event.did) attempt(event.step);
        break;
      }
    }
  }
  const periods = all.map((outage) => ({
    outage,
    from: dayIn(zone, outage.start),
    to: outage.end && dayIn(zone, outage.end),
  }));
  return (day: string) =>
    periods.flatMap(({ from, to, outage }) => (from <= day && (!to || to >= day) ? [outage] : []));
}
